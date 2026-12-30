import { useState } from 'react';
import { Award, CheckCircle2, Crown, Gift, Medal, Plus, Star, Trash2, Trophy } from 'lucide-react';
import {
  formatPGK,
  getCabCategoryLabel,
  type MilestoneTier,
  type MonthlyLeaderboardResponse,
} from '../shared/types';

interface MonthlyLeaderboardPanelProps {
  mode: 'driver' | 'admin';
  leaderboard: MonthlyLeaderboardResponse | null;
  selectedMonth: string;
  onMonthChange: (monthKey: string) => void;
  busy?: boolean;
  onClaimMilestone?: (milestoneId: string) => Promise<void>;
  onCreateMilestone?: (payload: {
    title: string;
    tier: MilestoneTier;
    target_earnings_pgk: number;
    bonus_pgk: number;
    min_rating: number;
  }) => Promise<void>;
  onDeleteMilestone?: (milestoneId: string) => Promise<void>;
  onAdminAwardMilestone?: (driverId: string, milestoneId: string) => Promise<void>;
}

const TIER_STYLES: Record<
  MilestoneTier,
  { border: string; badge: string; bar: string; label: string }
> = {
  bronze: {
    border: 'border-amber-200 dark:border-amber-900/60',
    badge: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
    bar: 'bg-amber-600',
    label: 'Bronze Tier',
  },
  silver: {
    border: 'border-slate-300 dark:border-slate-700',
    badge: 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200',
    bar: 'bg-slate-600 dark:bg-slate-400',
    label: 'Silver Tier',
  },
  gold: {
    border: 'border-yellow-300 dark:border-yellow-800/70',
    badge: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-950/60 dark:text-yellow-300',
    bar: 'bg-amber-500',
    label: 'Gold Tier',
  },
  platinum: {
    border: 'border-emerald-300 dark:border-emerald-800/70',
    badge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    bar: 'bg-emerald-600',
    label: 'Platinum Tier',
  },
};

export function MonthlyLeaderboardPanel({
  mode,
  leaderboard,
  selectedMonth,
  onMonthChange,
  busy = false,
  onClaimMilestone,
  onCreateMilestone,
  onDeleteMilestone,
  onAdminAwardMilestone,
}: MonthlyLeaderboardPanelProps) {
  const [newMilestone, setNewMilestone] = useState({
    title: '',
    tier: 'gold' as MilestoneTier,
    target_earnings_pgk: '2000',
    bonus_pgk: '180',
    min_rating: '4.6',
  });
  const [awardDriverId, setAwardDriverId] = useState('');
  const [awardMilestoneId, setAwardMilestoneId] = useState('');

  if (!leaderboard) {
    return (
      <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
        Loading Port Moresby monthly taxi partner leaderboard…
      </div>
    );
  }

  const currentMonthKey = leaderboard.available_months[0]?.key || leaderboard.month_key;
  const isCurrentMonth = leaderboard.month_key === currentMonthKey;
  const myEntry = leaderboard.my_entry;
  const myEarnings = myEntry?.month_earnings_pgk ?? 0;
  const myRating = myEntry?.rating ?? 5.0;
  const claimedSet = new Set(leaderboard.my_claimed_milestone_ids || []);
  const topThree = leaderboard.entries.slice(0, 3);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateMilestone || !newMilestone.title.trim()) return;
    await onCreateMilestone({
      title: newMilestone.title.trim(),
      tier: newMilestone.tier,
      target_earnings_pgk: Number(newMilestone.target_earnings_pgk),
      bonus_pgk: Number(newMilestone.bonus_pgk),
      min_rating: Number(newMilestone.min_rating),
    });
    setNewMilestone({
      title: '',
      tier: 'gold',
      target_earnings_pgk: '2000',
      bonus_pgk: '180',
      min_rating: '4.6',
    });
  };

  const handleAwardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onAdminAwardMilestone || !awardDriverId || !awardMilestoneId) return;
    await onAdminAwardMilestone(awardDriverId, awardMilestoneId);
    setAwardMilestoneId('');
  };

  return (
    <div className="space-y-6">
      {/* Header & Month Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Trophy className="w-5 h-5 text-amber-500" />
            Port Moresby Monthly Taxi Partner Leaderboard
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Rankings and PGK bonus milestones for verified Port Moresby taxi &amp; cab partners ({leaderboard.month_label}).
          </p>
        </div>

        <select
          value={selectedMonth || leaderboard.month_key}
          onChange={(e) => onMonthChange(e.target.value)}
          className="min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
        >
          {leaderboard.available_months.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}
            </option>
          ))}
        </select>
      </div>

      {/* Top KPI Summary */}
      {mode === 'driver' ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-4 rounded-2xl bg-slate-900 text-white">
            <p className="text-[11px] text-slate-400">Your Monthly Rank</p>
            <p className="font-display text-2xl font-bold mt-1 tabular-nums">
              {myEntry ? `#${myEntry.rank}` : '—'}
              <span className="text-xs font-normal text-slate-400 ml-1">
                / {leaderboard.total_partners}
              </span>
            </p>
          </div>
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Month Earnings</p>
            <p className="font-mono text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
              {formatPGK(myEarnings)}
            </p>
          </div>
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Month Trips</p>
            <p className="font-mono text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums">
              {myEntry?.month_trips ?? 0}
            </p>
          </div>
          <div className="p-4 rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20">
            <p className="text-[11px] text-emerald-800 dark:text-emerald-300">Milestone Bonuses</p>
            <p className="font-mono text-xl sm:text-2xl font-bold text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums">
              +{formatPGK(myEntry?.month_bonuses_pgk ?? 0)}
            </p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-4 rounded-2xl bg-slate-900 text-white">
            <p className="text-[11px] text-slate-400">Active Taxi Partners</p>
            <p className="font-display text-2xl font-bold mt-1 tabular-nums">{leaderboard.total_partners}</p>
          </div>
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Fleet Monthly Earnings</p>
            <p className="font-mono text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
              {formatPGK(leaderboard.total_pool_earnings_pgk)}
            </p>
          </div>
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Active Bonus Tiers</p>
            <p className="font-mono text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums">
              {leaderboard.milestones.length}
            </p>
          </div>
          <div className="p-4 rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20">
            <p className="text-[11px] text-emerald-800 dark:text-emerald-300">Bonuses Disbursed</p>
            <p className="font-mono text-xl sm:text-2xl font-bold text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums">
              {formatPGK(leaderboard.total_bonuses_paid_pgk)}
            </p>
          </div>
        </div>
      )}

      {/* Monthly Bonus Milestones Track */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <Gift className="w-4 h-4 text-emerald-600" />
            Monthly Earnings Bonus Milestones
          </p>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Paid directly to Driver Wallet in PGK
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {leaderboard.milestones.map((ms) => {
            const style = TIER_STYLES[ms.tier] || TIER_STYLES.gold;
            const pct = Math.min(100, Math.round((myEarnings / Math.max(1, ms.target_earnings_pgk)) * 100));
            const remaining = Math.max(0, ms.target_earnings_pgk - myEarnings);
            const isClaimed = claimedSet.has(ms.id);
            const ratingOk = myRating >= ms.min_rating;
            const canClaim =
              mode === 'driver' &&
              isCurrentMonth &&
              Boolean(myEntry) &&
              !isClaimed &&
              myEarnings >= ms.target_earnings_pgk &&
              ratingOk;

            return (
              <div
                key={ms.id}
                className={`p-4 rounded-2xl border bg-white dark:bg-slate-900 flex flex-col justify-between gap-3 ${style.border}`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className={`inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md ${style.badge}`}>
                        {style.label}
                      </span>
                      <p className="text-sm font-bold text-slate-900 dark:text-white mt-1.5">{ms.title}</p>
                    </div>
                    <span className="font-mono text-sm font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums shrink-0">
                      +{formatPGK(ms.bonus_pgk)}
                    </span>
                  </div>

                  <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    Target: <strong className="text-slate-800 dark:text-slate-200">{formatPGK(ms.target_earnings_pgk)}</strong> · Min {ms.min_rating.toFixed(1)}★
                  </p>

                  {mode === 'driver' && (
                    <div className="space-y-1">
                      <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${style.bar}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] text-slate-500 tabular-nums">
                        <span>{pct}% complete</span>
                        <span>
                          {remaining > 0 ? `${formatPGK(remaining)} to go` : 'Target reached'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {mode === 'driver' ? (
                  isClaimed ? (
                    <div className="min-h-[36px] px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Bonus Claimed
                    </div>
                  ) : canClaim && onClaimMilestone ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onClaimMilestone(ms.id)}
                      className="min-h-[36px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                      <Gift className="w-3.5 h-3.5" />
                      Claim +{formatPGK(ms.bonus_pgk)}
                    </button>
                  ) : (
                    <div className="min-h-[36px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 text-[11px] font-medium inline-flex items-center justify-center text-center">
                      {!isCurrentMonth
                        ? 'Past month archive'
                        : !myEntry
                        ? 'Approval required'
                        : !ratingOk
                        ? `Requires ${ms.min_rating.toFixed(1)}★ rating`
                        : `Earn ${formatPGK(remaining)} more`}
                    </div>
                  )
                ) : (
                  onDeleteMilestone && (
                    <div className="flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800">
                      <span className="text-[11px] text-slate-400">
                        {leaderboard.recent_claims.filter((c) => c.milestone_id === ms.id).length} claimed
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onDeleteMilestone(ms.id)}
                        className="text-[11px] font-semibold text-red-600 hover:underline inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        Remove
                      </button>
                    </div>
                  )
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Top 3 Port Moresby Taxi Partners Podium */}
      {topThree.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <Crown className="w-4 h-4 text-amber-500" />
            Top Performers — {leaderboard.month_label}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {topThree.map((entry) => {
              const isFirst = entry.rank === 1;
              const isSecond = entry.rank === 2;
              const accent = isFirst
                ? 'border-amber-400/80 bg-gradient-to-br from-amber-50/80 to-white dark:from-amber-950/30 dark:to-slate-900'
                : isSecond
                ? 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900'
                : 'border-orange-200 dark:border-orange-900/60 bg-white dark:bg-slate-900';

              return (
                <div
                  key={entry.driver_id}
                  className={`p-4 rounded-2xl border shadow-xs flex flex-col justify-between gap-3 ${accent}`}
                >
                  <div className="flex items-center gap-3">
                    <div className="relative shrink-0">
                      <img
                        src={entry.avatar_url}
                        alt={entry.name}
                        referrerPolicy="no-referrer"
                        className="w-12 h-12 rounded-full object-cover border-2 border-white dark:border-slate-800 shadow-xs"
                      />
                      <span
                        className={`absolute -bottom-1 -right-1 w-6 h-6 rounded-full text-[11px] font-extrabold flex items-center justify-center border-2 border-white dark:border-slate-900 ${
                          isFirst
                            ? 'bg-amber-500 text-white'
                            : isSecond
                            ? 'bg-slate-500 text-white'
                            : 'bg-orange-600 text-white'
                        }`}
                      >
                        {entry.rank}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                        {entry.name}
                        {entry.is_me && (
                          <span className="ml-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                            (You)
                          </span>
                        )}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {entry.vehicle_type} · {entry.vehicle_plate}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {getCabCategoryLabel(entry.vehicle_class)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-end justify-between pt-2 border-t border-slate-200/70 dark:border-slate-800">
                    <div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Monthly Earnings</p>
                      <p className="font-mono text-lg font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {formatPGK(entry.month_earnings_pgk)}
                      </p>
                    </div>
                    <div className="text-right text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      <p className="font-semibold text-slate-800 dark:text-slate-200">
                        {entry.month_trips} trips · ★ {entry.rating.toFixed(2)}
                      </p>
                      {entry.highest_milestone_title && (
                        <p className="text-emerald-600 dark:text-emerald-400 font-semibold">
                          {entry.highest_milestone_title}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Full Partner Standings Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <p className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <Medal className="w-4 h-4 text-emerald-600" />
            All Ranked Port Moresby Taxi &amp; Cab Partners
          </p>
          <span className="text-[11px] text-slate-500 tabular-nums">
            {leaderboard.entries.length} partner{leaderboard.entries.length === 1 ? '' : 's'}
          </span>
        </div>

        {leaderboard.entries.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No approved taxi partners ranked for {leaderboard.month_label} yet. Once verified drivers complete Port Moresby trips, live standings appear here automatically.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Rank</th>
                  <th className="py-2.5 px-4 font-semibold">Taxi Partner</th>
                  <th className="py-2.5 px-4 font-semibold">Cab Category &amp; Plate</th>
                  <th className="py-2.5 px-4 font-semibold">Trips &amp; Rating</th>
                  <th className="py-2.5 px-4 font-semibold">Milestone</th>
                  <th className="py-2.5 px-4 font-semibold text-right">Month Earnings</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {leaderboard.entries.map((entry) => (
                  <tr
                    key={entry.driver_id}
                    className={
                      entry.is_me
                        ? 'bg-emerald-50/70 dark:bg-emerald-950/30'
                        : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/30'
                    }
                  >
                    <td className="py-3 px-4 font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                      #{entry.rank}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        <img
                          src={entry.avatar_url}
                          alt={entry.name}
                          referrerPolicy="no-referrer"
                          className="w-8 h-8 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                        />
                        <div>
                          <p className="font-semibold text-slate-900 dark:text-white">
                            {entry.name}
                            {entry.is_me && (
                              <span className="ml-1.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                                You
                              </span>
                            )}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {entry.level} Partner{entry.username ? ` · @${entry.username}` : ''}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-medium text-slate-900 dark:text-white">{entry.vehicle_type}</p>
                      <p className="text-[11px] text-slate-500">
                        {getCabCategoryLabel(entry.vehicle_class)} · {entry.vehicle_plate}
                      </p>
                    </td>
                    <td className="py-3 px-4 tabular-nums">
                      <p className="font-semibold text-slate-900 dark:text-white">{entry.month_trips} trips</p>
                      <p className="text-[11px] text-amber-600 dark:text-amber-400 inline-flex items-center gap-0.5">
                        <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                        {entry.rating.toFixed(2)}
                      </p>
                    </td>
                    <td className="py-3 px-4">
                      {entry.highest_milestone_title ? (
                        <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
                          <Award className="w-3.5 h-3.5" />
                          {entry.highest_milestone_title}
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-400">In progress</span>
                      )}
                      {entry.month_bonuses_pgk > 0 && (
                        <p className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
                          +{formatPGK(entry.month_bonuses_pgk)} paid
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {formatPGK(entry.month_earnings_pgk)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Admin Controls: Create New Milestone & Manual Bonus Award + Claims History */}
      {mode === 'admin' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {onCreateMilestone && (
            <form
              onSubmit={handleCreateSubmit}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 text-xs"
            >
              <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-emerald-600" />
                Add Monthly Bonus Milestone
              </h4>
              <input
                type="text"
                required
                value={newMilestone.title}
                onChange={(e) => setNewMilestone({ ...newMilestone, title: e.target.value })}
                placeholder="Milestone name (e.g. Boroko Legend)"
                className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">Target Earnings (K)</span>
                  <input
                    type="number"
                    required
                    min={50}
                    step={50}
                    value={newMilestone.target_earnings_pgk}
                    onChange={(e) => setNewMilestone({ ...newMilestone, target_earnings_pgk: e.target.value })}
                    className="w-full px-2.5 py-2 font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">Bonus Payout (K)</span>
                  <input
                    type="number"
                    required
                    min={5}
                    step={5}
                    value={newMilestone.bonus_pgk}
                    onChange={(e) => setNewMilestone({ ...newMilestone, bonus_pgk: e.target.value })}
                    className="w-full px-2.5 py-2 font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">Tier</span>
                  <select
                    value={newMilestone.tier}
                    onChange={(e) => setNewMilestone({ ...newMilestone, tier: e.target.value as MilestoneTier })}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="bronze">Bronze</option>
                    <option value="silver">Silver</option>
                    <option value="gold">Gold</option>
                    <option value="platinum">Platinum</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-500">Min Rating (★)</span>
                  <input
                    type="number"
                    required
                    min={3}
                    max={5}
                    step={0.1}
                    value={newMilestone.min_rating}
                    onChange={(e) => setNewMilestone({ ...newMilestone, min_rating: e.target.value })}
                    className="w-full px-2.5 py-2 font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full min-h-[40px] py-2 font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl disabled:opacity-50"
              >
                Publish Milestone Tier
              </button>
            </form>
          )}

          {onAdminAwardMilestone && (
            <form
              onSubmit={handleAwardSubmit}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 text-xs"
            >
              <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Award className="w-4 h-4 text-amber-500" />
                Award Milestone Bonus
              </h4>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                Credit an unclaimed milestone bonus directly to an approved taxi partner&apos;s wallet with double-entry ledger posting.
              </p>
              <select
                required
                value={awardDriverId}
                onChange={(e) => setAwardDriverId(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">Select approved taxi partner…</option>
                {leaderboard.entries.map((e) => (
                  <option key={e.driver_id} value={e.driver_id}>
                    #{e.rank} {e.name} ({e.vehicle_plate}) — {formatPGK(e.month_earnings_pgk)}
                  </option>
                ))}
              </select>
              <select
                required
                value={awardMilestoneId}
                onChange={(e) => setAwardMilestoneId(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">Select bonus milestone…</option>
                {leaderboard.milestones.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title} (+{formatPGK(m.bonus_pgk)})
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={busy || !awardDriverId || !awardMilestoneId}
                className="w-full min-h-[40px] py-2 font-semibold bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 text-white rounded-xl disabled:opacity-50"
              >
                Credit Bonus to Driver Wallet
              </button>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
            <h4 className="text-sm font-bold text-slate-900 dark:text-white">
              Recent Milestone Payouts
            </h4>
            {leaderboard.recent_claims.length === 0 ? (
              <p className="text-[11px] text-slate-500">
                No milestone bonuses claimed yet for {leaderboard.month_label}.
              </p>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {leaderboard.recent_claims.map((cl) => (
                  <div
                    key={cl.id}
                    className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-white truncate">{cl.driver_name}</p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {cl.milestone_title} · {cl.awarded_by === 'admin_award' ? 'Admin Award' : 'Driver Claim'}
                      </p>
                    </div>
                    <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400 tabular-nums shrink-0">
                      +{formatPGK(cl.bonus_pgk)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
