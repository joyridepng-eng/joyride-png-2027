import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  LifeBuoy,
  MessageCircle,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  UserRound,
  X,
} from 'lucide-react';
import { apiRequest, createJoyRideSocket } from '../lib/api';
import type { AssistantChatMessage, ComplaintRecord } from '../shared/types';

interface JoyRideAssistantProps {
  portal: 'rider' | 'driver';
  token?: string | null;
  userId?: string | null;
  userName?: string | null;
  activeTripId?: string | null;
  onTicketUpdated?: () => void;
}

const RIDER_STARTERS = [
  'How does per-km pricing work?',
  'Why is my ride queued?',
  'How do I use my Start PIN?',
  'I left an item in the cab',
];

const DRIVER_STARTERS = [
  'Why can’t I go online?',
  'How does phone GPS work?',
  'Explain the 80/20 split',
  'I need a password reset',
];

function renderSafeMessageLines(text: string) {
  const lines = text.split('\n');
  return (
    <div className="space-y-1.5 leading-relaxed">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} className="h-1" />;
        if (line.startsWith('- ') || line.startsWith('• ')) {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-0.5">
              <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />
              <span>{line.slice(2)}</span>
            </div>
          );
        }
        return <p key={idx}>{line}</p>;
      })}
    </div>
  );
}

const CATEGORY_LABELS: Record<ComplaintRecord['category'], string> = {
  support: 'General Support',
  lost_item: 'Lost Item',
  dispute: 'Fare / Billing Dispute',
  safety: 'Safety / Urgent',
};

function createWelcomeMessage(portal: 'rider' | 'driver'): AssistantChatMessage {
  return {
    id: `welcome_${portal}`,
    role: 'assistant',
    text:
      portal === 'driver'
        ? 'Hi! I’m the JoyRide PNG Driver Assistant. Ask me anything about phone-only GPS, going Available for Business, queued trip auto-allocation, Start PINs, the 80/20 earnings split, or payouts. If something needs Admin action (like account approval, password reset, or a dispute), I’ll help escalate it straight to Administration.'
        : 'Hi! I’m the JoyRide PNG Rider Assistant. Ask me anything about booking a ride, map pins, per-km pricing, queued bookings when no drivers are online, your 4-digit Start PIN, Charter rides, payments, or receipts. If an issue is beyond my jurisdiction (like a refund, lost item, or safety report), I can escalate it directly to Administration.',
    created_at: new Date().toISOString(),
  };
}

export function JoyRideAssistant({
  portal,
  token,
  userId,
  userName,
  activeTripId,
  onTicketUpdated,
}: JoyRideAssistantProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'chat' | 'escalations'>('chat');
  const [messages, setMessages] = useState<AssistantChatMessage[]>(() => [createWelcomeMessage(portal)]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Escalation composer state
  const [escalatingMsgId, setEscalatingMsgId] = useState<string | null>(null);
  const [manualEscalateOpen, setManualEscalateOpen] = useState(false);
  const [escCategory, setEscCategory] = useState<ComplaintRecord['category']>('support');
  const [escSubject, setEscSubject] = useState('');
  const [escDetails, setEscDetails] = useState('');
  const [escReason, setEscReason] = useState('');
  const [escContactName, setEscContactName] = useState(userName || '');
  const [escContactInfo, setEscContactInfo] = useState('');
  const [escBusy, setEscBusy] = useState(false);

  // User's escalated tickets tracker
  const [tickets, setTickets] = useState<ComplaintRecord[]>([]);
  const [unreadAdminReplyCount, setUnreadAdminReplyCount] = useState(0);

  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (userName && !escContactName) setEscContactName(userName);
  }, [userName, escContactName]);

  useEffect(() => {
    if (open && view === 'chat') {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, open, view, sending, escalatingMsgId, manualEscalateOpen]);

  const fetchMyTickets = useCallback(async () => {
    if (!token) return;
    try {
      const res = await apiRequest<{ tickets: ComplaintRecord[] }>('/api/tickets', { token });
      setTickets(res.tickets || []);
    } catch {
      // ignore transient error
    }
  }, [token]);

  useEffect(() => {
    if (!token) {
      setTickets([]);
      return;
    }
    void fetchMyTickets();
  }, [token, fetchMyTickets]);

  // Listen for real-time Admin replies on escalated tickets
  useEffect(() => {
    if (!token || !userId) return;
    const socket = createJoyRideSocket(portal, userId, token);
    socket.on('ticket:updated', () => {
      void fetchMyTickets();
      onTicketUpdated?.();
      if (!open || view !== 'escalations') {
        setUnreadAdminReplyCount((c) => c + 1);
      }
    });
    return () => {
      socket.disconnect();
    };
  }, [token, userId, portal, fetchMyTickets, onTicketUpdated, open, view]);

  const sendMessage = async (rawText: string) => {
    const clean = rawText.trim();
    if (!clean || sending) return;
    setErrorMsg(null);
    const userMsg: AssistantChatMessage = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      text: clean,
      created_at: new Date().toISOString(),
    };
    const nextHistory = [...messages.filter((m) => !m.id.startsWith('welcome_')), userMsg].slice(-10);
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSending(true);
    try {
      const res = await apiRequest<{
        reply: string;
        needs_admin_escalation: boolean;
        escalation_category: ComplaintRecord['category'];
        escalation_subject: string;
        escalation_reason: string;
        quick_replies: string[];
      }>('/api/assistant/chat', {
        method: 'POST',
        token: token || undefined,
        body: {
          portal,
          message: clean,
          history: nextHistory.slice(0, -1).map((m) => ({ role: m.role, text: m.text })),
          trip_id: activeTripId || null,
          guest_name: userName || undefined,
        },
      });
      const aiMsg: AssistantChatMessage = {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        text: res.reply,
        created_at: new Date().toISOString(),
        should_escalate: res.needs_admin_escalation,
        suggested_category: res.escalation_category,
        suggested_subject: res.escalation_subject,
        escalation_reason: res.escalation_reason,
        quick_replies: res.quick_replies,
      };
      setMessages((prev) => [...prev, aiMsg]);
      if (res.needs_admin_escalation) {
        setEscCategory(res.escalation_category || 'support');
        setEscSubject(res.escalation_subject || `${portal === 'driver' ? 'Driver' : 'Rider'} support request`);
        setEscDetails(clean);
        setEscReason(res.escalation_reason || 'Requested issue requires Administration attention.');
        setEscalatingMsgId(aiMsg.id);
        setManualEscalateOpen(false);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reach JoyRide AI Assistant right now.');
    } finally {
      setSending(false);
    }
  };

  const handleEscalateSubmit = async (sourceMsgId?: string) => {
    const cleanSubject = escSubject.trim();
    const cleanDetails = escDetails.trim();
    if (cleanSubject.length < 3 || cleanDetails.length < 5) {
      setErrorMsg('Please enter a short subject and details before escalating to Administration.');
      return;
    }
    if (!token && !escContactName.trim()) {
      setErrorMsg('Please enter your name so Administration can follow up with you.');
      return;
    }
    setEscBusy(true);
    setErrorMsg(null);
    try {
      const transcript = messages
        .filter((m) => !m.id.startsWith('welcome_'))
        .slice(-12)
        .map((m) => ({
          role: m.role,
          text: m.text.slice(0, 1800),
          created_at: m.created_at,
        }));
      const res = await apiRequest<{ ticket: ComplaintRecord }>('/api/assistant/escalate', {
        method: 'POST',
        token: token || undefined,
        body: {
          portal,
          category: escCategory,
          subject: cleanSubject,
          details: cleanDetails,
          escalation_reason: escReason || 'Escalated from JoyRide AI Assistant.',
          trip_id: activeTripId || null,
          contact_name: escContactName.trim() || userName || undefined,
          contact_info: escContactInfo.trim() || undefined,
          transcript,
        },
      });
      const ticketId = res.ticket.id;
      if (sourceMsgId) {
        setMessages((prev) =>
          prev.map((m) => (m.id === sourceMsgId ? { ...m, escalated_ticket_id: ticketId } : m))
        );
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `sys_${Date.now()}`,
          role: 'assistant',
          text: `Escalated to JoyRide PNG Administration (Ticket ${ticketId}). Our operations team now has your full conversation and will respond directly in this app.`,
          created_at: new Date().toISOString(),
        },
      ]);
      setEscalatingMsgId(null);
      setManualEscalateOpen(false);
      setEscSubject('');
      setEscDetails('');
      setEscReason('');
      if (token) {
        void fetchMyTickets();
        onTicketUpdated?.();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to escalate to Administration right now.');
    } finally {
      setEscBusy(false);
    }
  };

  const openManualEscalation = () => {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    setEscCategory('support');
    setEscSubject(lastUser ? lastUser.text.slice(0, 65) : `${portal === 'driver' ? 'Driver' : 'Rider'} Admin request`);
    setEscDetails(lastUser ? lastUser.text : '');
    setEscReason('User requested direct escalation to JoyRide PNG Administration.');
    setEscalatingMsgId(null);
    setManualEscalateOpen(true);
    setView('chat');
  };

  const handleResetChat = () => {
    setMessages([createWelcomeMessage(portal)]);
    setErrorMsg(null);
    setEscalatingMsgId(null);
    setManualEscalateOpen(false);
  };

  const starters = portal === 'driver' ? DRIVER_STARTERS : RIDER_STARTERS;
  const escalatedTickets = tickets.filter((t) => t.source === 'ai_escalation' || t.replies.length > 0);
  const openEscCount = tickets.filter((t) => t.status !== 'resolved').length;

  return (
    <>
      {/* Floating Launcher Button */}
      {!open && (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            setUnreadAdminReplyCount(0);
          }}
          aria-label="Open JoyRide AI Assistant"
          className="fixed bottom-5 right-4 sm:right-6 z-[950] min-h-[48px] pl-3.5 pr-4 py-2.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white shadow-xl shadow-emerald-950/25 border border-emerald-400/40 inline-flex items-center gap-2 text-xs sm:text-sm font-semibold transition-transform hover:scale-[1.03] active:scale-[0.98]"
        >
          <span className="relative flex h-6 w-6 items-center justify-center rounded-full bg-white/15">
            <Sparkles className="w-3.5 h-3.5" />
          </span>
          <span>Ask Assistant</span>
          {unreadAdminReplyCount > 0 && (
            <span className="ml-0.5 px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-bold tabular-nums">
              {unreadAdminReplyCount}
            </span>
          )}
        </button>
      )}

      {/* Slide-Up Assistant Drawer */}
      {open && (
        <div
          role="dialog"
          aria-label="JoyRide PNG AI Assistant"
          className="fixed bottom-3 right-3 left-3 sm:left-auto sm:right-6 sm:bottom-5 z-[960] sm:w-[400px] h-[min(640px,calc(100dvh-2rem))] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-emerald-600 flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4 text-white" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold leading-tight truncate">JoyRide Assistant</p>
                <p className="text-[11px] text-emerald-300 leading-tight truncate">
                  {portal === 'driver' ? 'Driver Partner Support' : 'Rider Support'} · Auto-escalates to Admin
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleResetChat}
                title="New conversation"
                className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                title="Close Assistant"
                className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Sub-Tabs + Direct Escalate Shortcut */}
          <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
            <div className="inline-flex bg-slate-200/70 dark:bg-slate-800 p-0.5 rounded-xl text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setView('chat')}
                className={`px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 transition-colors ${
                  view === 'chat'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <MessageCircle className="w-3.5 h-3.5" />
                Chat
              </button>
              {token && (
                <button
                  type="button"
                  onClick={() => {
                    setView('escalations');
                    setUnreadAdminReplyCount(0);
                    void fetchMyTickets();
                  }}
                  className={`px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 transition-colors ${
                    view === 'escalations'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <LifeBuoy className="w-3.5 h-3.5" />
                  Admin ({openEscCount})
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={openManualEscalation}
              className="px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap"
            >
              <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
              Escalate to Admin
            </button>
          </div>

          {/* Chat View */}
          {view === 'chat' && (
            <>
              <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 bg-white dark:bg-slate-900">
                {messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  const showEscCard =
                    msg.role === 'assistant' &&
                    msg.should_escalate &&
                    !msg.escalated_ticket_id;
                  return (
                    <div key={msg.id} className="space-y-2">
                      <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[88%] px-3.5 py-2.5 rounded-2xl text-xs sm:text-[13px] ${
                            isUser
                              ? 'bg-emerald-600 text-white rounded-br-sm'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-bl-sm'
                          }`}
                        >
                          {isUser ? <p className="leading-relaxed">{msg.text}</p> : renderSafeMessageLines(msg.text)}
                        </div>
                      </div>

                      {msg.escalated_ticket_id && (
                        <div className="ml-1 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Sent to Admin · {msg.escalated_ticket_id}
                        </div>
                      )}

                      {showEscCard && escalatingMsgId === msg.id && (
                        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 space-y-2.5 text-xs">
                          <div className="flex items-start gap-2 text-amber-950 dark:text-amber-200">
                            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                            <div>
                              <p className="font-bold">Escalate to JoyRide PNG Admin</p>
                              <p className="text-[11px] opacity-90">
                                {msg.escalation_reason || 'This request requires human Administration review.'}
                              </p>
                            </div>
                          </div>
                          <div className="grid grid-cols-1 gap-2">
                            <select
                              value={escCategory}
                              onChange={(e) => setEscCategory(e.target.value as ComplaintRecord['category'])}
                              className="w-full px-2.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs"
                            >
                              {Object.entries(CATEGORY_LABELS).map(([val, label]) => (
                                <option key={val} value={val}>
                                  {label}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={escSubject}
                              onChange={(e) => setEscSubject(e.target.value)}
                              placeholder="Subject for Administration"
                              className="w-full px-2.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs"
                            />
                            <textarea
                              rows={2}
                              value={escDetails}
                              onChange={(e) => setEscDetails(e.target.value)}
                              placeholder="Add any extra details (trip date, amount, phone, etc.)"
                              className="w-full px-2.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs resize-none"
                            />
                            {!token && (
                              <div className="grid grid-cols-2 gap-2">
                                <input
                                  type="text"
                                  value={escContactName}
                                  onChange={(e) => setEscContactName(e.target.value)}
                                  placeholder="Your name *"
                                  className="px-2.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs"
                                />
                                <input
                                  type="text"
                                  value={escContactInfo}
                                  onChange={(e) => setEscContactInfo(e.target.value)}
                                  placeholder="Phone / Username"
                                  className="px-2.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs"
                                />
                              </div>
                            )}
                          </div>
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEscalatingMsgId(null)}
                              className="px-3 py-1.5 rounded-lg text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-amber-100/60"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={escBusy}
                              onClick={() => void handleEscalateSubmit(msg.id)}
                              className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                            >
                              <Send className="w-3 h-3" />
                              {escBusy ? 'Escalating…' : 'Send to Admin'}
                            </button>
                          </div>
                        </div>
                      )}

                      {showEscCard && escalatingMsgId !== msg.id && (
                        <button
                          type="button"
                          onClick={() => {
                            setEscCategory(msg.suggested_category || 'support');
                            setEscSubject(msg.suggested_subject || 'Support request');
                            setEscDetails(msg.escalation_reason || msg.text.slice(0, 180));
                            setEscReason(msg.escalation_reason || '');
                            setEscalatingMsgId(msg.id);
                          }}
                          className="ml-1 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-[11px] font-semibold inline-flex items-center gap-1.5 hover:bg-amber-100"
                        >
                          <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                          Escalate this to Admin
                          <ChevronRight className="w-3 h-3" />
                        </button>
                      )}

                      {!isUser && msg.quick_replies && msg.quick_replies.length > 0 && msg.id === messages[messages.length - 1]?.id && !sending && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {msg.quick_replies.map((qr) => (
                            <button
                              key={qr}
                              type="button"
                              onClick={() => void sendMessage(qr)}
                              className="px-2.5 py-1 rounded-full border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-[11px] font-medium hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                            >
                              {qr}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Starter chips when conversation is fresh */}
                {messages.length === 1 && !sending && !manualEscalateOpen && (
                  <div className="pt-1 flex flex-wrap gap-1.5">
                    {starters.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => void sendMessage(prompt)}
                        className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 text-[11px] font-medium hover:border-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-left"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                )}

                {/* Direct manual escalation form */}
                {manualEscalateOpen && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 text-amber-950 dark:text-amber-200">
                        <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold">Send directly to Administration</p>
                          <p className="text-[11px] opacity-90">
                            Our operations team will review your message and reply in-app.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setManualEscalateOpen(false)}
                        className="text-amber-700 dark:text-amber-300"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <select
                      value={escCategory}
                      onChange={(e) => setEscCategory(e.target.value as ComplaintRecord['category'])}
                      className="w-full px-2.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs"
                    >
                      {Object.entries(CATEGORY_LABELS).map(([val, label]) => (
                        <option key={val} value={val}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={escSubject}
                      onChange={(e) => setEscSubject(e.target.value)}
                      placeholder="Short subject"
                      className="w-full px-2.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs"
                    />
                    <textarea
                      rows={3}
                      value={escDetails}
                      onChange={(e) => setEscDetails(e.target.value)}
                      placeholder="Describe how Administration can help..."
                      className="w-full px-2.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs resize-none"
                    />
                    {!token && (
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={escContactName}
                          onChange={(e) => setEscContactName(e.target.value)}
                          placeholder="Your name *"
                          className="px-2.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs"
                        />
                        <input
                          type="text"
                          value={escContactInfo}
                          onChange={(e) => setEscContactInfo(e.target.value)}
                          placeholder="Phone / Username"
                          className="px-2.5 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs"
                        />
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={escBusy}
                      onClick={() => void handleEscalateSubmit()}
                      className="w-full min-h-[38px] px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {escBusy ? 'Sending to Admin…' : 'Submit Escalation to Admin'}
                    </button>
                  </div>
                )}

                {sending && (
                  <div className="flex justify-start">
                    <div className="px-3.5 py-2.5 rounded-2xl rounded-bl-sm bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 text-xs inline-flex items-center gap-2">
                      <span className="flex gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce" />
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:120ms]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:240ms]" />
                      </span>
                      Thinking…
                    </div>
                  </div>
                )}

                {errorMsg && (
                  <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="flex-1">{errorMsg}</span>
                    <button type="button" onClick={() => setErrorMsg(null)}>
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                <div ref={endRef} />
              </div>

              {/* Input Bar */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendMessage(input);
                }}
                className="p-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center gap-2 shrink-0"
              >
                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  disabled={sending}
                  placeholder={
                    portal === 'driver'
                      ? 'Ask about GPS, trips, earnings, payouts…'
                      : 'Ask about fares, pins, PIN code, rides…'
                  }
                  className="flex-1 min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400"
                />
                <button
                  type="submit"
                  disabled={!input.trim() || sending}
                  aria-label="Send message"
                  className="min-h-[42px] min-w-[42px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center justify-center disabled:opacity-45 shrink-0"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </>
          )}

          {/* Escalations / Admin Replies View */}
          {view === 'escalations' && (
            <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5 bg-white dark:bg-slate-900">
              {escalatedTickets.length === 0 && tickets.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
                  <UserRound className="w-7 h-7 mx-auto text-slate-400" />
                  <p className="font-semibold text-slate-700 dark:text-slate-200">No Admin escalations yet</p>
                  <p>
                    Whenever a query is beyond the assistant’s jurisdiction, escalate it to Administration and replies will appear right here in real time.
                  </p>
                </div>
              ) : (
                tickets.map((tk) => (
                  <div
                    key={tk.id}
                    className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-slate-900 dark:text-white leading-snug">
                        {tk.subject}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                          tk.status === 'resolved'
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                            : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        {tk.status}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tk.id} · {CATEGORY_LABELS[tk.category]}
                      {tk.source === 'ai_escalation' ? ' · AI Escalated' : ''}
                    </p>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{tk.details}</p>
                    {tk.replies.length > 0 && (
                      <div className="pt-1.5 space-y-1">
                        {tk.replies.map((rep) => (
                          <div
                            key={rep.id}
                            className="p-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-900 text-[11px]"
                          >
                            <span className="font-bold text-emerald-800 dark:text-emerald-300">
                              {rep.sender_name}:{' '}
                            </span>
                            <span className="text-slate-700 dark:text-slate-200">{rep.text}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
