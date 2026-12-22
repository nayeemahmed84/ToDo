import {
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDocs,
  query,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase';
import { isValidFirestoreDocId, isValidShareToken } from './security';

export interface ActiveShareLink {
  token: string;
  listId: string;
  ownerUid: string;
  active: boolean;
  createdAtMs: number;
}

/**
 * Generates a 256-bit cryptographically random share link token (64 hex chars).
 */
export function generateShareToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildShareLinkUrl(listId: string, token: string): string {
  return `${window.location.origin}/?share=${encodeURIComponent(listId)}&token=${encodeURIComponent(token)}`;
}

/**
 * Returns the owner's existing active share link for `listId`, if one exists.
 */
export async function getActiveShareLink(
  listId: string,
  ownerUid: string
): Promise<ActiveShareLink | null> {
  if (!isValidFirestoreDocId(listId)) return null;
  const q = query(
    collection(db, 'shareLinks'),
    where('ownerUid', '==', ownerUid),
    where('listId', '==', listId)
  );
  const snap = await getDocs(q);
  for (const d of snap.docs) {
    const data = d.data();
    if (data.active === true && isValidShareToken(d.id)) {
      return {
        token: d.id,
        listId: String(data.listId),
        ownerUid: String(data.ownerUid),
        active: true,
        createdAtMs: typeof data.createdAtMs === 'number' ? data.createdAtMs : 0,
      };
    }
  }
  return null;
}

/**
 * Creates a new revocable share link for `listId`, deleting any previous links
 * owned by `ownerUid` for that list so only one active token exists at a time.
 */
export async function createOrRotateShareLink(
  listId: string,
  ownerUid: string
): Promise<ActiveShareLink> {
  if (!isValidFirestoreDocId(listId)) {
    throw new Error('Invalid list identifier.');
  }

  const existingQuery = query(
    collection(db, 'shareLinks'),
    where('ownerUid', '==', ownerUid),
    where('listId', '==', listId)
  );
  const existingSnap = await getDocs(existingQuery);

  const token = generateShareToken();
  const createdAtMs = Date.now();
  await setDoc(doc(db, 'shareLinks', token), {
    listId,
    ownerUid,
    active: true,
    createdAtMs,
  });

  await Promise.all(
    existingSnap.docs
      .filter((d) => d.id !== token)
      .map((d) => deleteDoc(d.ref).catch(() => {}))
  );

  return {
    token,
    listId,
    ownerUid,
    active: true,
    createdAtMs,
  };
}

/**
 * Revokes all share links owned by `ownerUid` for `listId`.
 */
export async function revokeShareLinksForList(
  listId: string,
  ownerUid: string
): Promise<void> {
  if (!isValidFirestoreDocId(listId)) return;
  const q = query(
    collection(db, 'shareLinks'),
    where('ownerUid', '==', ownerUid),
    where('listId', '==', listId)
  );
  const snap = await getDocs(q);
  await Promise.all(snap.docs.map((d) => deleteDoc(d.ref).catch(() => {})));
}

/**
 * Joins a shared list using either:
 * - a valid revocable share token (atomic batch: write private joinClaim + append UID), or
 * - a verified email invitation stored at `/lists/{listId}/shares/{email.toLowerCase()}`.
 */
export async function joinListWithInvite(params: {
  listId: string;
  userUid: string;
  token?: string | null;
}): Promise<void> {
  const { listId, userUid, token } = params;
  if (!isValidFirestoreDocId(listId)) {
    throw new Error('Invalid share link.');
  }

  const listRef = doc(db, 'lists', listId);
  if (token) {
    if (!isValidShareToken(token)) {
      throw new Error('Invalid or revoked share link token.');
    }
    const batch = writeBatch(db);
    batch.set(doc(db, 'lists', listId, 'joinClaims', userUid), {
      uid: userUid,
      token,
      createdAtMs: Date.now(),
    });
    batch.update(listRef, {
      memberUids: arrayUnion(userUid),
    });
    await batch.commit();
    return;
  }

  // Fallback: verified email invitation match (enforced by Firestore rules)
  const batch = writeBatch(db);
  batch.update(listRef, {
    memberUids: arrayUnion(userUid),
  });
  await batch.commit();
}
