import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  arrayRemove,
  arrayUnion,
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

const PROJECT_ID = 'todo-pwa-rules-test';
const OWNER_UID = 'owner-uid';
const MEMBER_UID = 'member-uid';
const OTHER_MEMBER_UID = 'member-2-uid';
const OUTSIDER_UID = 'outsider-uid';
const VALID_TOKEN_1 = 'a'.repeat(64);
const VALID_TOKEN_NO_MEMBERS = 'b'.repeat(64);
const REVOKED_TOKEN = 'c'.repeat(64);
const OTHER_LIST_TOKEN = 'd'.repeat(64);
const VALID_ICAL_TOKEN = 'e'.repeat(48);

describe('Firestore security rules', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules },
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'lists', 'list-1'), {
        title: 'Shared Groceries',
        ownerUid: OWNER_UID,
        memberUids: [MEMBER_UID],
        color: 'blue',
        background: 'field',
        customBackgroundActive: false,
      });
      await setDoc(doc(db, 'lists', 'list-no-members'), {
        title: 'Fresh List',
        ownerUid: OWNER_UID,
      });
      await setDoc(doc(db, 'lists', 'list-1', 'items', 'owner-item'), {
        listId: 'list-1',
        ownerUid: OWNER_UID,
        text: 'Buy milk',
        done: false,
      });
      await setDoc(doc(db, 'lists', 'list-1', 'items', 'member-item'), {
        listId: 'list-1',
        ownerUid: MEMBER_UID,
        text: 'Buy bread',
        done: false,
      });
      await setDoc(doc(db, 'groups', 'group-1'), {
        title: 'Work',
        ownerUid: OWNER_UID,
      });
    });
  });

  describe('owner capabilities', () => {
    it('allows owner to read, update settings, manage membership, and delete list', async () => {
      const db = testEnv.authenticatedContext(OWNER_UID).firestore();
      const listRef = doc(db, 'lists', 'list-1');

      await assertSucceeds(getDoc(listRef));
      await assertSucceeds(updateDoc(listRef, { title: 'Weekly Groceries', icon: '🛒' }));
      await assertSucceeds(updateDoc(listRef, { memberUids: arrayUnion(OTHER_MEMBER_UID) }));
      await assertSucceeds(updateDoc(listRef, { memberUids: arrayRemove(MEMBER_UID) }));
      await assertSucceeds(
        setDoc(doc(db, 'lists', 'list-1', 'shares', 'invite-1'), {
          email: 'friend@example.com',
          role: 'member',
        })
      );
      await assertSucceeds(deleteDoc(doc(db, 'lists', 'list-1', 'items', 'member-item')));
      await assertSucceeds(deleteDoc(listRef));
    });

    it('prevents owner from rewriting ownerUid on a list', async () => {
      const db = testEnv.authenticatedContext(OWNER_UID).firestore();
      await assertFails(updateDoc(doc(db, 'lists', 'list-1'), { ownerUid: MEMBER_UID }));
    });
  });

  describe('member capabilities and restrictions', () => {
    it('allows member to read list, change preset theme, collaborate on items, and leave', async () => {
      const db = testEnv.authenticatedContext(MEMBER_UID).firestore();
      const listRef = doc(db, 'lists', 'list-1');

      await assertSucceeds(getDoc(listRef));
      await assertSucceeds(updateDoc(listRef, { color: 'green' }));
      await assertSucceeds(updateDoc(listRef, { background: 'coast', customBackgroundActive: false }));

      // Collaborative item operations
      await assertSucceeds(getDoc(doc(db, 'lists', 'list-1', 'items', 'owner-item')));
      await assertSucceeds(
        updateDoc(doc(db, 'lists', 'list-1', 'items', 'owner-item'), {
          done: true,
          notes: 'Picked up 2%',
        })
      );
      await assertSucceeds(
        setDoc(doc(db, 'lists', 'list-1', 'items', 'new-member-item'), {
          listId: 'list-1',
          ownerUid: MEMBER_UID,
          text: 'Buy eggs',
          done: false,
        })
      );
      // Member can delete their own item
      await assertSucceeds(deleteDoc(doc(db, 'lists', 'list-1', 'items', 'member-item')));
      // Member can leave the list
      await assertSucceeds(updateDoc(listRef, { memberUids: arrayRemove(MEMBER_UID) }));
    });

    it('denies member from modifying protected list fields, membership of others, shares, or deleting list', async () => {
      const db = testEnv.authenticatedContext(MEMBER_UID).firestore();
      const listRef = doc(db, 'lists', 'list-1');

      await assertFails(updateDoc(listRef, { ownerUid: MEMBER_UID }));
      await assertFails(updateDoc(listRef, { title: 'Hijacked' }));
      await assertFails(updateDoc(listRef, { icon: '💀' }));
      await assertFails(updateDoc(listRef, { groupId: 'group-1' }));
      await assertFails(updateDoc(listRef, { customBackgroundActive: true }));
      await assertFails(updateDoc(listRef, { backgroundImageUrl: 'https://evil.example/bg.jpg' }));
      await assertFails(updateDoc(listRef, { memberUids: arrayUnion(OTHER_MEMBER_UID) }));
      await assertFails(updateDoc(listRef, { memberUids: [OTHER_MEMBER_UID] }));
      await assertFails(deleteDoc(listRef));
      await assertFails(
        setDoc(doc(db, 'lists', 'list-1', 'shares', 'invite-1'), {
          email: 'evil@example.com',
        })
      );
    });

    it('denies member from rewriting item ownerUid/listId, spoofing creates, or deleting others items', async () => {
      const db = testEnv.authenticatedContext(MEMBER_UID).firestore();

      await assertFails(
        updateDoc(doc(db, 'lists', 'list-1', 'items', 'owner-item'), {
          ownerUid: MEMBER_UID,
        })
      );
      await assertFails(
        updateDoc(doc(db, 'lists', 'list-1', 'items', 'owner-item'), {
          listId: 'other-list',
        })
      );
      await assertFails(
        setDoc(doc(db, 'lists', 'list-1', 'items', 'spoof-owner'), {
          listId: 'list-1',
          ownerUid: OWNER_UID,
          text: 'Spoofed',
          done: false,
        })
      );
      await assertFails(
        setDoc(doc(db, 'lists', 'list-1', 'items', 'wrong-list'), {
          listId: 'list-other',
          ownerUid: MEMBER_UID,
          text: 'Mismatched listId',
          done: false,
        })
      );
      await assertFails(deleteDoc(doc(db, 'lists', 'list-1', 'items', 'owner-item')));
    });
  });

  describe('capability-based share links, email invites, and unrelated users', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'shareLinks', VALID_TOKEN_1), {
          listId: 'list-1',
          ownerUid: OWNER_UID,
          active: true,
          createdAtMs: Date.now(),
        });
        await setDoc(doc(db, 'shareLinks', VALID_TOKEN_NO_MEMBERS), {
          listId: 'list-no-members',
          ownerUid: OWNER_UID,
          active: true,
          createdAtMs: Date.now(),
        });
        await setDoc(doc(db, 'shareLinks', REVOKED_TOKEN), {
          listId: 'list-1',
          ownerUid: OWNER_UID,
          active: false,
          createdAtMs: Date.now(),
        });
        await setDoc(doc(db, 'shareLinks', OTHER_LIST_TOKEN), {
          listId: 'list-no-members',
          ownerUid: OWNER_UID,
          active: true,
          createdAtMs: Date.now(),
        });
        await setDoc(doc(db, 'lists', 'list-1', 'shares', 'invited@example.com'), {
          email: 'invited@example.com',
          role: 'member',
          status: 'invited',
        });
      });
    });

    it('denies bare listId self-join without a valid invite token or verified email invite', async () => {
      const db = testEnv.authenticatedContext(OUTSIDER_UID).firestore();

      await assertFails(getDoc(doc(db, 'lists', 'list-1')));
      await assertFails(getDoc(doc(db, 'lists', 'list-1', 'items', 'owner-item')));
      await assertFails(
        updateDoc(doc(db, 'lists', 'list-1'), { memberUids: arrayUnion(OUTSIDER_UID) })
      );
      await assertFails(
        updateDoc(doc(db, 'lists', 'list-no-members'), { memberUids: arrayUnion(OUTSIDER_UID) })
      );
    });

    it('allows signed-in user with active share token to join via atomic joinClaim batch and keeps claims private', async () => {
      const db = testEnv.authenticatedContext(OUTSIDER_UID).firestore();
      const memberDb = testEnv.authenticatedContext(MEMBER_UID).firestore();

      // Join list-1 with active token
      const batch1 = writeBatch(db);
      batch1.set(doc(db, 'lists', 'list-1', 'joinClaims', OUTSIDER_UID), {
        uid: OUTSIDER_UID,
        token: VALID_TOKEN_1,
        createdAtMs: Date.now(),
      });
      batch1.update(doc(db, 'lists', 'list-1'), { memberUids: arrayUnion(OUTSIDER_UID) });
      await assertSucceeds(batch1.commit());

      // Join list-no-members where memberUids does not exist yet
      const batch2 = writeBatch(db);
      batch2.set(doc(db, 'lists', 'list-no-members', 'joinClaims', OUTSIDER_UID), {
        uid: OUTSIDER_UID,
        token: VALID_TOKEN_NO_MEMBERS,
        createdAtMs: Date.now(),
      });
      batch2.update(doc(db, 'lists', 'list-no-members'), { memberUids: arrayUnion(OUTSIDER_UID) });
      await assertSucceeds(batch2.commit());

      // Idempotent self-join with valid token also succeeds
      const batch3 = writeBatch(db);
      batch3.set(doc(db, 'lists', 'list-1', 'joinClaims', OUTSIDER_UID), {
        uid: OUTSIDER_UID,
        token: VALID_TOKEN_1,
        createdAtMs: Date.now(),
      });
      batch3.update(doc(db, 'lists', 'list-1'), { memberUids: arrayUnion(OUTSIDER_UID) });
      await assertSucceeds(batch3.commit());

      // Can read list after joining
      await assertSucceeds(getDoc(doc(db, 'lists', 'list-1')));
      // Other member cannot read OUTSIDER_UID's private joinClaim (token does not leak)
      await assertFails(getDoc(doc(memberDb, 'lists', 'list-1', 'joinClaims', OUTSIDER_UID)));
    });

    it('denies joining with revoked, mismatched-list, or short share tokens', async () => {
      const db = testEnv.authenticatedContext(OUTSIDER_UID).firestore();

      const revokedBatch = writeBatch(db);
      revokedBatch.set(doc(db, 'lists', 'list-1', 'joinClaims', OUTSIDER_UID), {
        uid: OUTSIDER_UID,
        token: REVOKED_TOKEN,
        createdAtMs: Date.now(),
      });
      revokedBatch.update(doc(db, 'lists', 'list-1'), { memberUids: arrayUnion(OUTSIDER_UID) });
      await assertFails(revokedBatch.commit());

      const wrongListBatch = writeBatch(db);
      wrongListBatch.set(doc(db, 'lists', 'list-1', 'joinClaims', OUTSIDER_UID), {
        uid: OUTSIDER_UID,
        token: OTHER_LIST_TOKEN,
        createdAtMs: Date.now(),
      });
      wrongListBatch.update(doc(db, 'lists', 'list-1'), { memberUids: arrayUnion(OUTSIDER_UID) });
      await assertFails(wrongListBatch.commit());

      const shortTokenBatch = writeBatch(db);
      shortTokenBatch.set(doc(db, 'lists', 'list-1', 'joinClaims', OUTSIDER_UID), {
        uid: OUTSIDER_UID,
        token: 'short-token',
        createdAtMs: Date.now(),
      });
      shortTokenBatch.update(doc(db, 'lists', 'list-1'), { memberUids: arrayUnion(OUTSIDER_UID) });
      await assertFails(shortTokenBatch.commit());
    });

    it('allows joining with verified email invite and denies unverified email', async () => {
      const verifiedDb = testEnv
        .authenticatedContext('invited-uid', { email: 'Invited@Example.com', email_verified: true })
        .firestore();
      const unverifiedDb = testEnv
        .authenticatedContext('unverified-uid', { email: 'invited@example.com', email_verified: false })
        .firestore();

      await assertFails(
        updateDoc(doc(unverifiedDb, 'lists', 'list-1'), { memberUids: arrayUnion('unverified-uid') })
      );
      await assertSucceeds(
        updateDoc(doc(verifiedDb, 'lists', 'list-1'), { memberUids: arrayUnion('invited-uid') })
      );
    });

    it('protects shareLinks ownership and prevents outsiders/members from managing links', async () => {
      const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();
      const memberDb = testEnv.authenticatedContext(MEMBER_UID).firestore();
      const outsiderDb = testEnv.authenticatedContext(OUTSIDER_UID).firestore();
      const newToken = 'f'.repeat(64);

      await assertSucceeds(
        setDoc(doc(ownerDb, 'shareLinks', newToken), {
          listId: 'list-1',
          ownerUid: OWNER_UID,
          active: true,
          createdAtMs: Date.now(),
        })
      );
      await assertSucceeds(
        getDocs(query(collection(ownerDb, 'shareLinks'), where('ownerUid', '==', OWNER_UID)))
      );
      await assertFails(
        getDocs(query(collection(outsiderDb, 'shareLinks'), where('ownerUid', '==', OWNER_UID)))
      );
      await assertFails(
        setDoc(doc(memberDb, 'shareLinks', 'm'.repeat(64)), {
          listId: 'list-1',
          ownerUid: MEMBER_UID,
          active: true,
          createdAtMs: Date.now(),
        })
      );
      await assertFails(deleteDoc(doc(memberDb, 'shareLinks', VALID_TOKEN_1)));
      await assertSucceeds(deleteDoc(doc(ownerDb, 'shareLinks', newToken)));
    });

    it('denies unrelated user from abusing membership updates or accessing lists/items/groups', async () => {
      const db = testEnv.authenticatedContext(OUTSIDER_UID).firestore();
      const listRef = doc(db, 'lists', 'list-1');

      // Cannot remove existing members while joining
      await assertFails(updateDoc(listRef, { memberUids: [OUTSIDER_UID] }));
      // Cannot add another user instead of self
      await assertFails(updateDoc(listRef, { memberUids: [MEMBER_UID, OTHER_MEMBER_UID] }));
      // Cannot add self plus another user
      await assertFails(updateDoc(listRef, { memberUids: [MEMBER_UID, OUTSIDER_UID, OTHER_MEMBER_UID] }));
      // Cannot duplicate existing member without joining
      await assertFails(updateDoc(listRef, { memberUids: [MEMBER_UID, MEMBER_UID] }));
      // Cannot change another field while joining
      const mixedBatch = writeBatch(db);
      mixedBatch.set(doc(db, 'lists', 'list-1', 'joinClaims', OUTSIDER_UID), {
        uid: OUTSIDER_UID,
        token: VALID_TOKEN_1,
        createdAtMs: Date.now(),
      });
      mixedBatch.update(listRef, {
        memberUids: arrayUnion(OUTSIDER_UID),
        title: 'Taken over',
      });
      await assertFails(mixedBatch.commit());
      // Cannot read or write items
      await assertFails(getDoc(doc(db, 'lists', 'list-1', 'items', 'owner-item')));
      await assertFails(
        setDoc(doc(db, 'lists', 'list-1', 'items', 'outsider-item'), {
          listId: 'list-1',
          ownerUid: OUTSIDER_UID,
          text: 'Unauthorized',
          done: false,
        })
      );
      // Cannot access owner's group
      await assertFails(getDoc(doc(db, 'groups', 'group-1')));
      await assertFails(updateDoc(doc(db, 'groups', 'group-1'), { title: 'Hacked' }));
      await assertFails(deleteDoc(doc(db, 'groups', 'group-1')));
    });
  });

  describe('icalFeeds, user profiles, size limits, and default deny', () => {
    it('prevents icalFeeds ownerUid reassignment, short tokens, and listing', async () => {
      const attackerDb = testEnv.authenticatedContext(OUTSIDER_UID).firestore();

      await assertFails(
        setDoc(doc(attackerDb, 'icalFeeds', 'short'), {
          ownerUid: OUTSIDER_UID,
          createdAtMs: Date.now(),
        })
      );
      await assertSucceeds(
        setDoc(doc(attackerDb, 'icalFeeds', VALID_ICAL_TOKEN), {
          ownerUid: OUTSIDER_UID,
          createdAtMs: Date.now(),
        })
      );
      await assertSucceeds(getDoc(doc(attackerDb, 'icalFeeds', VALID_ICAL_TOKEN)));
      await assertFails(getDocs(collection(attackerDb, 'icalFeeds')));
      // CRITICAL: updating ownerUid to victim must fail
      await assertFails(
        updateDoc(doc(attackerDb, 'icalFeeds', VALID_ICAL_TOKEN), {
          ownerUid: OWNER_UID,
        })
      );
      await assertSucceeds(deleteDoc(doc(attackerDb, 'icalFeeds', VALID_ICAL_TOKEN)));
    });

    it('blocks listing /users to prevent PII enumeration while allowing direct getDoc', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'users', OWNER_UID), {
          displayName: 'Owner',
          email: 'owner@example.com',
        });
      });
      const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();
      const outsiderDb = testEnv.authenticatedContext(OUTSIDER_UID).firestore();

      await assertSucceeds(getDoc(doc(outsiderDb, 'users', OWNER_UID)));
      await assertFails(getDocs(collection(outsiderDb, 'users')));
      await assertFails(
        setDoc(doc(outsiderDb, 'users', OWNER_UID), { displayName: 'Spoofed' })
      );
      await assertSucceeds(
        setDoc(doc(ownerDb, 'users', OWNER_UID), { displayName: 'Owner Updated', email: 'owner@example.com' })
      );
    });

    it('enforces size limits and denies unknown collections by default', async () => {
      const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();

      await assertFails(
        setDoc(doc(ownerDb, 'lists', 'list-1', 'items', 'huge-item'), {
          listId: 'list-1',
          ownerUid: OWNER_UID,
          text: 'x'.repeat(2500),
          done: false,
        })
      );
      await assertFails(
        updateDoc(doc(ownerDb, 'lists', 'list-1'), {
          title: 'x'.repeat(250),
        })
      );
      await assertFails(
        setDoc(doc(ownerDb, 'unknownCollection', 'doc-1'), { foo: 'bar' })
      );
      await assertFails(getDoc(doc(ownerDb, 'unknownCollection', 'doc-1')));
    });
  });

  describe('groups remain owner-only', () => {
    it('allows owner CRUD on groups while keeping ownerUid immutable', async () => {
      const db = testEnv.authenticatedContext(OWNER_UID).firestore();
      await assertSucceeds(getDoc(doc(db, 'groups', 'group-1')));
      await assertSucceeds(updateDoc(doc(db, 'groups', 'group-1'), { title: 'Work & Projects' }));
      await assertFails(updateDoc(doc(db, 'groups', 'group-1'), { ownerUid: MEMBER_UID }));
      await assertSucceeds(deleteDoc(doc(db, 'groups', 'group-1')));
    });
  });

  describe('app collection and collectionGroup queries', () => {
    it('allows all app queries for owners and members and denies unfiltered queries', async () => {
      const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();
      const memberDb = testEnv.authenticatedContext(MEMBER_UID).firestore();
      const outsiderDb = testEnv.authenticatedContext(OUTSIDER_UID).firestore();

      // Owned lists query
      await assertSucceeds(
        getDocs(query(collection(ownerDb, 'lists'), where('ownerUid', '==', OWNER_UID)))
      );
      // Shared lists query (array-contains)
      await assertSucceeds(
        getDocs(query(collection(memberDb, 'lists'), where('memberUids', 'array-contains', MEMBER_UID)))
      );
      await assertSucceeds(
        getDocs(query(collection(outsiderDb, 'lists'), where('memberUids', 'array-contains', OUTSIDER_UID)))
      );
      // Owned items collectionGroup query
      await assertSucceeds(
        getDocs(query(collectionGroup(ownerDb, 'items'), where('ownerUid', '==', OWNER_UID)))
      );
      // Owned groups query
      await assertSucceeds(
        getDocs(query(collection(ownerDb, 'groups'), where('ownerUid', '==', OWNER_UID)))
      );
      // Shared list items subcollection query
      await assertSucceeds(getDocs(collection(memberDb, 'lists', 'list-1', 'items')));

      // Unfiltered lists query must still be denied
      await assertFails(getDocs(collection(outsiderDb, 'lists')));
      // Outsider reading items of list-1 must still be denied
      await assertFails(getDocs(collection(outsiderDb, 'lists', 'list-1', 'items')));
    });
  });

  describe('shared list live presence rules', () => {
    it('allows members to read presence and manage only their own presence doc while blocking outsiders', async () => {
      const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();
      const memberDb = testEnv.authenticatedContext(MEMBER_UID).firestore();
      const outsiderDb = testEnv.authenticatedContext(OUTSIDER_UID).firestore();

      // Owner and member can write their own presence docs
      await assertSucceeds(
        setDoc(doc(ownerDb, 'lists', 'list-1', 'presence', OWNER_UID), {
          uid: OWNER_UID,
          displayName: 'Owner',
          lastActiveAtMs: Date.now(),
          typingContext: null,
        })
      );
      await assertSucceeds(
        setDoc(doc(memberDb, 'lists', 'list-1', 'presence', MEMBER_UID), {
          uid: MEMBER_UID,
          displayName: 'Member',
          lastActiveAtMs: Date.now(),
          typingContext: 'add-task',
        })
      );

      // Members can read each other's presence
      await assertSucceeds(getDocs(collection(memberDb, 'lists', 'list-1', 'presence')));
      await assertSucceeds(getDoc(doc(ownerDb, 'lists', 'list-1', 'presence', MEMBER_UID)));

      // Member cannot impersonate owner or spoof uid field
      await assertFails(
        setDoc(doc(memberDb, 'lists', 'list-1', 'presence', OWNER_UID), {
          uid: OWNER_UID,
          displayName: 'Spoofed',
          lastActiveAtMs: Date.now(),
        })
      );
      await assertFails(
        setDoc(doc(memberDb, 'lists', 'list-1', 'presence', MEMBER_UID), {
          uid: OWNER_UID,
          displayName: 'Mismatched',
          lastActiveAtMs: Date.now(),
        })
      );
      await assertFails(deleteDoc(doc(memberDb, 'lists', 'list-1', 'presence', OWNER_UID)));

      // Member can clean up own presence doc
      await assertSucceeds(deleteDoc(doc(memberDb, 'lists', 'list-1', 'presence', MEMBER_UID)));

      // Outsider cannot read or write presence
      await assertFails(getDocs(collection(outsiderDb, 'lists', 'list-1', 'presence')));
      await assertFails(
        setDoc(doc(outsiderDb, 'lists', 'list-1', 'presence', OUTSIDER_UID), {
          uid: OUTSIDER_UID,
          displayName: 'Outsider',
          lastActiveAtMs: Date.now(),
        })
      );
    });
  });
});
