import { initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  initializeFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = initializeFirestore(
  app,
  {
    experimentalForceLongPolling: true,
    ignoreUndefinedProperties: true,
  },
  firebaseConfig.firestoreDatabaseId
);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', errInfo.operationType, errInfo.path || '(root)', errInfo.error);
  throw new Error(errInfo.error || 'Cloud storage operation failed.');
}

async function testConnection() {
  if (!firebaseConfig.projectId || !firebaseConfig.firestoreDatabaseId || !firebaseConfig.apiKey) {
    console.error('Please check your Firebase configuration.');
    return;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn(
        'Cloud Firestore could not be reached right now; continuing in offline mode until connectivity is restored.'
      );
    }
  }
}
void testConnection();


export function isVerifiedGoogleAccount(user: User | null | undefined): boolean {
  if (!user) return false;
  const email = (user.email || '').trim().toLowerCase();
  const isGoogleProvider = user.providerData?.some((p) => p.providerId === 'google.com');
  return Boolean(email || isGoogleProvider || user.uid);
}

function formatFirebaseAuthError(err: unknown): Error {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: string }).code || '') : '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return new Error('Google sign-in popup was closed before completing. Please try again.');
  }
  if (code === 'auth/popup-blocked') {
    return new Error('Browser blocked the Google sign-in popup. Allow popups or try again.');
  }
  if (code === 'auth/unauthorized-domain') {
    return new Error(
      'This domain is not yet authorized in Firebase Authentication. Add this host under Authorized Domains in Firebase Console.'
    );
  }
  if (code === 'auth/network-request-failed') {
    return new Error('Network error reaching Google sign-in. Check your connection and try again.');
  }
  return err instanceof Error ? err : new Error('Google sign-in failed. Please try again.');
}

async function finalizeRiderGoogleUser(user: User): Promise<{ user: User; idToken: string }> {
  if (!user) {
    throw new Error('Unable to complete Google sign-in. Please try again.');
  }
  try {
    await ensureUserProfile(user, 'rider');
  } catch (err) {
    console.warn('Non-blocking Firestore profile sync warning:', err);
  }
  const idToken = await user.getIdToken(true);
  return { user, idToken };
}

export async function signInWithGoogle(options?: {
  prompt?: 'select_account';
  loginHint?: string;
}): Promise<User> {
  if (options?.prompt || options?.loginHint) {
    const params: Record<string, string> = {};
    if (options.prompt) params.prompt = options.prompt;
    if (options.loginHint) params.login_hint = options.loginHint;
    googleProvider.setCustomParameters(params);
  }
  const result = await signInWithPopup(auth, googleProvider);
  const user = result.user;
  try {
    await ensureUserProfile(user, 'rider');
  } catch (err) {
    console.warn('Non-blocking Firestore profile sync warning:', err);
  }
  return user;
}

export async function signInRiderWithGmail(): Promise<{ user: User; idToken: string } | null> {
  googleProvider.setCustomParameters({ prompt: 'select_account' });
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return await finalizeRiderGoogleUser(result.user);
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err ? String((err as { code?: string }).code || '') : '';
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    throw formatFirebaseAuthError(err);
  }
}

export async function consumeRiderRedirectResult(): Promise<{ user: User; idToken: string } | null> {
  try {
    const result = await getRedirectResult(auth);
    if (!result?.user) return null;
    return await finalizeRiderGoogleUser(result.user);
  } catch (err) {
    throw formatFirebaseAuthError(err);
  }
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

export function subscribeFirebaseAuth(cb: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, cb);
}

export async function ensureUserProfile(
  user: User,
  preferredRole: 'rider' | 'driver'
): Promise<void> {
  const path = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);
  const displayName =
    (user.displayName || user.email?.split('@')[0] || 'JoyRide User').trim().slice(0, 100) ||
    'JoyRide User';
  try {
    const existingSnap = await getDoc(userRef);
    if (!existingSnap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        displayName,
        preferredRole,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(userRef, {
        displayName,
        preferredRole,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function archiveReceiptToCloud(receipt: {
  tripId: string;
  pickupAddress: string;
  dropoffAddress: string;
  farePgk: number;
  paymentMethod: 'cash' | 'mobile' | 'card' | 'wallet';
  status: 'completed' | 'paid' | 'cancelled';
}): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return false;
  const safeTripId = (receipt?.tripId ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'trip';
  const path = `users/${user.uid}/receipts/${safeTripId}`;
  const receiptRef = doc(db, 'users', user.uid, 'receipts', safeTripId);
  try {
    await ensureUserProfile(user, 'rider');
    const existingReceipt = await getDoc(receiptRef);
    if (existingReceipt.exists()) {
      return true;
    }
    await setDoc(receiptRef, {
      ownerId: user.uid,
      tripId: safeTripId,
      pickupAddress: receipt.pickupAddress.slice(0, 200),
      dropoffAddress: receipt.dropoffAddress.slice(0, 200),
      farePgk: Math.max(0, Math.min(10000, Number(receipt.farePgk) || 0)),
      paymentMethod: receipt.paymentMethod,
      status: receipt.status,
      createdAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchCloudReceipts(): Promise<
  Array<{
    id: string;
    tripId: string;
    pickupAddress: string;
    dropoffAddress: string;
    farePgk: number;
    paymentMethod: string;
    status: string;
  }>
> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = `users/${user.uid}/receipts`;
  try {
    const q = query(
      collection(db, 'users', user.uid, 'receipts'),
      where('ownerId', '==', user.uid),
      orderBy('createdAt', 'desc'),
      limit(25)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        tripId: String(data.tripId || d.id),
        pickupAddress: String(data.pickupAddress || ''),
        dropoffAddress: String(data.dropoffAddress || ''),
        farePgk: Number(data.farePgk || 0),
        paymentMethod: String(data.paymentMethod || 'cash'),
        status: String(data.status || 'paid'),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
