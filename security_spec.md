# Security Specification — Core Stream Engine Firestore Rules

## 1. Data Invariants
1. **Default Deny & Valid IDs**: Every document path not explicitly matched is denied; every single-doc ID (`userId`, `profileId`, `presetId`, `favoriteId`, `snapshotId`, `adminId`) must match `^[a-zA-Z0-9_\-]+$` and be `<= 128` chars.
2. **Verified Identity & Zero Self-Escalation**: Every write requires `request.auth != null && request.auth.token.email_verified == true`. On `/users/{userId}` creation, non-admins can only create `role == 'user'`; `role` and `uid` are immutable to non-admins on update.
3. **PII Isolation**: User email and private WhatsApp notification settings live strictly under `/users/{userId}/private/{profileId}` and are readable/writable only by `userId` (or verified admin), with `list` disabled for non-owners.
4. **Master Gate & Ownership Continuity**: Subcollections (`/users/{userId}/private/*`, `/users/{userId}/playlists/*`, `/users/{userId}/favorites/*`) verify parent `/users/{userId}` exists (`exists(...)`) and `ownerId == request.auth.uid == userId` remains immutable on update.
5. **Server Timestamps & Bounded Sizes**: Every `createdAt` equals `request.time` on create and stays immutable on update; every `updatedAt` equals `request.time`; every string has strict min/max lengths matching `firebase-blueprint.json`.
6. **Admin Snapshots Isolation**: Only verified admins (`/admins/$(request.auth.uid)` or verified bootstrap emails `tolgahanmeydan85@gmail.com`, `husehus92@gmail.com`) may read, list, create, or delete `/system_snapshots/{snapshotId}` and `/admins/{adminId}`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Self-Role Escalation**: Unprivileged user creates `/users/{uid}` with `role: "admin"` -> **DENIED**.
2. **Ghost / Shadow Field Injection**: User creates `/users/{uid}/favorites/{id}` with extra field `isVerified: true` -> **DENIED** (`keys().hasOnly(...)`).
3. **Unverified Email Write**: Authenticated user with `email_verified: false` writes `/users/{uid}/playlists/{id}` -> **DENIED**.
4. **Email Spoofing Admin Bypass**: Token has `email: "tolgahanmeydan85@gmail.com"` or `"husehus92@gmail.com"` with `email_verified: false` attempting `/system_snapshots` write -> **DENIED**.
5. **Cross-Tenant Ownership Spoof**: User A writes `/users/{uidA}/favorites/{id}` with `ownerId: uidB` -> **DENIED**.
6. **PII Blanket Read**: User B calls `get` on `/users/{uidA}/private/info` -> **DENIED**.
7. **Unbounded String / Denial of Wallet**: User sends 10KB `name` in `/users/{uid}/playlists/{id}` -> **DENIED**.
8. **ID Poisoning**: User creates `/users/{uid}/favorites/bad..id$slash` -> **DENIED** (`isValidId`).
9. **Client Timestamp Forgery**: User submits `createdAt: Timestamp(2020-01-01)` instead of `request.time` -> **DENIED**.
10. **Immutable Field Tampering**: User updates `ownerId` or `createdAt` on `/users/{uid}/playlists/{id}` -> **DENIED**.
11. **Orphaned Subcollection Write**: User creates `/users/{uid}/playlists/{id}` before `/users/{uid}` exists -> **DENIED** (`exists(...)` Master Gate).
12. **Privilege Escalation on `/admins`**: Non-admin tries creating `/admins/{uid}` -> **DENIED**.
