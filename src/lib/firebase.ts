import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from "firebase/firestore";
import { getFirestore } from "firebase/firestore";
import firebaseConfig from "../../firebase-applet-config.json";
import type { OverviewResponse, StreamItem } from "./api-client";

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export const ADMIN_ALLOWLIST_EMAIL = "tolgahanmeydan85@gmail.com";
export const ADMIN_ALLOWLIST_EMAILS = [
  "tolgahanmeydan85@gmail.com",
  "husehus92@gmail.com",
] as const;

function isAllowlistedAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return (ADMIN_ALLOWLIST_EMAILS as readonly string[]).includes(normalized);
}

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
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
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration.");
    }
  }
}

void testConnection();

export function sanitizeFirestoreId(raw: string, prefix = "doc"): string {
  const trimmed = String(raw || "").trim();
  const safeBase = trimmed.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  if (safeBase && safeBase === trimmed && safeBase.length <= 128) {
    return safeBase;
  }
  let hash = 2166136261;
  for (let i = 0; i < trimmed.length; i += 1) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(16);
  const head = (safeBase || prefix).slice(0, Math.max(1, 128 - suffix.length - 1));
  return `${head}_${suffix}`.slice(0, 128);
}

export async function signInWithGoogle(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

export type PreferredQuality = "all" | "4K" | "1080P" | "720P";
export type PresetFilterType = "all" | "live_tv" | "movie" | "series" | "yesilcam" | "turk_sinema";

export interface UserPrivateProfileDoc {
  uid: string;
  email: string;
  whatsappWebhookUrl?: string;
  preferredQuality: PreferredQuality;
  createdAt?: Timestamp | unknown;
  updatedAt?: Timestamp | unknown;
}

export interface UserFavoriteStreamDoc {
  id: string;
  ownerId: string;
  streamId: string;
  title: string;
  mediaType: "live_tv" | "movie" | "series" | "radio";
  category: string;
  qualityTier: string;
  streamUrl: string;
  createdAtMs: number;
}

export interface UserPlaylistPresetDoc {
  id: string;
  ownerId: string;
  name: string;
  filterType: PresetFilterType;
  qualityFilter: PreferredQuality;
  broadcasterFilter?: string;
  createdAtMs: number;
}

export interface SystemSnapshotDoc {
  id: string;
  authorId: string;
  totalStreams: number;
  activeStreams: number;
  vodMovies: number;
  vodSeries: number;
  vodYesilcam: number;
  vodTurkSinema: number;
  healthScore: number;
  summaryText: string;
  createdAtMs: number;
}

function toMillis(ts: unknown): number {
  if (ts && typeof (ts as { toMillis?: () => number }).toMillis === "function") {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

export async function checkIsFirebaseAdmin(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  if (isAllowlistedAdminEmail(user.email)) return true;
  const uid = sanitizeFirestoreId(user.uid, "user");
  const path = `admins/${uid}`;
  try {
    const snap = await getDoc(doc(db, "admins", uid));
    return snap.exists();
  } catch {
    // Non-admins do not have read access if path differs; treat safely as non-admin unless verified allowlisted
    void path;
    return false;
  }
}

export async function ensureUserCloudProfiles(user: User): Promise<boolean> {
  if (!user.emailVerified || !user.email) return false;
  const uid = sanitizeFirestoreId(user.uid, "user");
  const publicPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/info`;

  let userExists = false;
  try {
    const publicRef = doc(db, "users", uid);
    const publicSnap = await getDoc(publicRef);
    userExists = publicSnap.exists();
    if (!userExists) {
      const displayName = (user.displayName || user.email.split("@")[0] || "Kullanıcı").trim().slice(0, 80);
      const isBootstrapAdmin = isAllowlistedAdminEmail(user.email);
      const publicPayload: Record<string, unknown> = {
        uid,
        displayName,
        role: isBootstrapAdmin ? "admin" : "user",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (user.photoURL && user.photoURL.length <= 512) {
        publicPayload.photoUrl = user.photoURL;
      }
      await setDoc(publicRef, publicPayload);
      userExists = true;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, publicPath);
  }

  if (!userExists) return false;

  try {
    const privateRef = doc(db, "users", uid, "private", "info");
    const privateSnap = await getDoc(privateRef);
    if (!privateSnap.exists()) {
      await setDoc(privateRef, {
        uid,
        email: user.email.slice(0, 160),
        preferredQuality: "1080P",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, privatePath);
  }

  return true;
}

export async function getUserPrivateProfile(uidRaw: string): Promise<UserPrivateProfileDoc | null> {
  const uid = sanitizeFirestoreId(uidRaw, "user");
  const path = `users/${uid}/private/info`;
  try {
    const snap = await getDoc(doc(db, "users", uid, "private", "info"));
    if (!snap.exists()) return null;
    return snap.data() as UserPrivateProfileDoc;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function updateUserPrivateSettings(
  user: User,
  patch: { preferredQuality: PreferredQuality; whatsappWebhookUrl?: string }
): Promise<void> {
  const uid = sanitizeFirestoreId(user.uid, "user");
  const path = `users/${uid}/private/info`;
  await ensureUserCloudProfiles(user);
  try {
    const ref = doc(db, "users", uid, "private", "info");
    const cleanUrl = (patch.whatsappWebhookUrl || "").trim().slice(0, 512);
    await updateDoc(ref, {
      email: (user.email || "").slice(0, 160),
      preferredQuality: patch.preferredQuality,
      whatsappWebhookUrl: cleanUrl,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listUserFavorites(uidRaw: string): Promise<UserFavoriteStreamDoc[]> {
  const uid = sanitizeFirestoreId(uidRaw, "user");
  const path = `users/${uid}/favorites`;
  try {
    const q = query(collection(db, "users", uid, "favorites"), where("ownerId", "==", uid), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          streamId: String(data.streamId || d.id),
          title: String(data.title || "Akış"),
          mediaType: (data.mediaType || "live_tv") as UserFavoriteStreamDoc["mediaType"],
          category: String(data.category || "Genel"),
          qualityTier: String(data.qualityTier || "HD"),
          streamUrl: String(data.streamUrl || ""),
          createdAtMs: toMillis(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addUserFavorite(user: User, stream: StreamItem): Promise<UserFavoriteStreamDoc> {
  const uid = sanitizeFirestoreId(user.uid, "user");
  const streamId = sanitizeFirestoreId(stream.id || stream.title || "stream", "strm");
  const favId = sanitizeFirestoreId(`fav_${streamId}`, "fav");
  const path = `users/${uid}/favorites/${favId}`;

  const rawUrl = String(stream.stream_url || "").trim();
  if (!/^https?:\/\/.{1,1016}$/i.test(rawUrl)) {
    throw new Error("Favoriye eklemek için geçerli bir http/https yayın bağlantısı gerekli.");
  }

  await ensureUserCloudProfiles(user);

  const rawType = (stream.channel_type || stream.type || "live_tv").toLowerCase();
  const mediaType: UserFavoriteStreamDoc["mediaType"] =
    rawType === "movie" || rawType === "series" || rawType === "radio" ? rawType : "live_tv";
  const title = (stream.title || "Bilinmeyen Kanal").trim().slice(0, 160) || "Bilinmeyen Kanal";
  const category = (stream.category || "Genel").trim().slice(0, 80) || "Genel";
  const qualityTier = (stream.quality_tier || stream.resolution || "HD").trim().slice(0, 20) || "HD";

  try {
    await setDoc(doc(db, "users", uid, "favorites", favId), {
      ownerId: uid,
      streamId,
      title,
      mediaType,
      category,
      qualityTier,
      streamUrl: rawUrl.slice(0, 1024),
      createdAt: serverTimestamp(),
    });
    return {
      id: favId,
      ownerId: uid,
      streamId,
      title,
      mediaType,
      category,
      qualityTier,
      streamUrl: rawUrl.slice(0, 1024),
      createdAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeUserFavorite(uidRaw: string, favIdRaw: string): Promise<void> {
  const uid = sanitizeFirestoreId(uidRaw, "user");
  const favId = sanitizeFirestoreId(favIdRaw, "fav");
  const path = `users/${uid}/favorites/${favId}`;
  try {
    await deleteDoc(doc(db, "users", uid, "favorites", favId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listUserPlaylistPresets(uidRaw: string): Promise<UserPlaylistPresetDoc[]> {
  const uid = sanitizeFirestoreId(uidRaw, "user");
  const path = `users/${uid}/playlists`;
  try {
    const q = query(collection(db, "users", uid, "playlists"), where("ownerId", "==", uid), limit(30));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          name: String(data.name || "Önayar"),
          filterType: (data.filterType || "all") as PresetFilterType,
          qualityFilter: (data.qualityFilter || "all") as PreferredQuality,
          broadcasterFilter: typeof data.broadcasterFilter === "string" ? data.broadcasterFilter : undefined,
          createdAtMs: toMillis(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveUserPlaylistPreset(
  user: User,
  input: {
    name: string;
    filterType: PresetFilterType;
    qualityFilter: PreferredQuality;
    broadcasterFilter?: string;
  }
): Promise<UserPlaylistPresetDoc> {
  const uid = sanitizeFirestoreId(user.uid, "user");
  const presetId = sanitizeFirestoreId(`preset_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, "preset");
  const path = `users/${uid}/playlists/${presetId}`;

  await ensureUserCloudProfiles(user);

  const name = input.name.trim().slice(0, 80);
  if (!name) {
    throw new Error("Önayar adı boş olamaz.");
  }

  const payload: Record<string, unknown> = {
    ownerId: uid,
    name,
    filterType: input.filterType,
    qualityFilter: input.qualityFilter,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const cleanBroadcaster = (input.broadcasterFilter || "").trim().slice(0, 40);
  if (cleanBroadcaster) {
    payload.broadcasterFilter = cleanBroadcaster;
  }

  try {
    await setDoc(doc(db, "users", uid, "playlists", presetId), payload);
    return {
      id: presetId,
      ownerId: uid,
      name,
      filterType: input.filterType,
      qualityFilter: input.qualityFilter,
      broadcasterFilter: cleanBroadcaster || undefined,
      createdAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteUserPlaylistPreset(uidRaw: string, presetIdRaw: string): Promise<void> {
  const uid = sanitizeFirestoreId(uidRaw, "user");
  const presetId = sanitizeFirestoreId(presetIdRaw, "preset");
  const path = `users/${uid}/playlists/${presetId}`;
  try {
    await deleteDoc(doc(db, "users", uid, "playlists", presetId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listAdminSystemSnapshots(): Promise<SystemSnapshotDoc[]> {
  const path = "system_snapshots";
  try {
    const q = query(collection(db, "system_snapshots"), limit(15));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          authorId: String(data.authorId || ""),
          totalStreams: Number(data.totalStreams || 0),
          activeStreams: Number(data.activeStreams || 0),
          vodMovies: Number(data.vodMovies || 0),
          vodSeries: Number(data.vodSeries || 0),
          vodYesilcam: Number(data.vodYesilcam || 0),
          vodTurkSinema: Number(data.vodTurkSinema || 0),
          healthScore: Number(data.healthScore || 0),
          summaryText: String(data.summaryText || ""),
          createdAtMs: toMillis(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveAdminSystemSnapshot(
  user: User,
  overview: OverviewResponse,
  summaryText: string,
  healthScore = 100
): Promise<SystemSnapshotDoc> {
  const authorId = sanitizeFirestoreId(user.uid, "admin");
  const snapshotId = sanitizeFirestoreId(`snap_${Date.now()}`, "snap");
  const path = `system_snapshots/${snapshotId}`;

  const totalStreams = Math.max(0, Math.round(overview.streams?.total || 0));
  const activeStreams = Math.max(0, Math.round(overview.streams?.active || 0));
  const vodMovies = Math.max(0, Math.round(overview.streams?.vodMovies || 0));
  const vodSeries = Math.max(0, Math.round(overview.streams?.vodSeries || 0));
  const vodYesilcam = Math.max(0, Math.round(overview.streams?.vodYesilcam || 0));
  const vodTurkSinema = Math.max(0, Math.round(overview.streams?.vodTurkSinema || 0));
  const clampedScore = Math.max(0, Math.min(100, Math.round(healthScore)));
  const cleanSummary = (summaryText || `Toplam ${totalStreams} kayıt / ${activeStreams} aktif yayın senkronize edildi.`)
    .trim()
    .slice(0, 1000);

  try {
    await setDoc(doc(db, "system_snapshots", snapshotId), {
      authorId,
      totalStreams,
      activeStreams,
      vodMovies,
      vodSeries,
      vodYesilcam,
      vodTurkSinema,
      healthScore: clampedScore,
      summaryText: cleanSummary,
      createdAt: serverTimestamp(),
    });
    return {
      id: snapshotId,
      authorId,
      totalStreams,
      activeStreams,
      vodMovies,
      vodSeries,
      vodYesilcam,
      vodTurkSinema,
      healthScore: clampedScore,
      summaryText: cleanSummary,
      createdAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteAdminSystemSnapshot(snapshotIdRaw: string): Promise<void> {
  const snapshotId = sanitizeFirestoreId(snapshotIdRaw, "snap");
  const path = `system_snapshots/${snapshotId}`;
  try {
    await deleteDoc(doc(db, "system_snapshots", snapshotId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
