import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
  addUserFavorite,
  auth,
  checkIsFirebaseAdmin,
  deleteAdminSystemSnapshot,
  deleteUserPlaylistPreset,
  ensureUserCloudProfiles,
  getUserPrivateProfile,
  listAdminSystemSnapshots,
  listUserFavorites,
  listUserPlaylistPresets,
  removeUserFavorite,
  sanitizeFirestoreId,
  saveAdminSystemSnapshot,
  saveUserPlaylistPreset,
  signInWithGoogle,
  signOutFirebase,
  updateUserPrivateSettings,
  type PreferredQuality,
  type PresetFilterType,
  type SystemSnapshotDoc,
  type UserFavoriteStreamDoc,
  type UserPlaylistPresetDoc,
  type UserPrivateProfileDoc,
} from "../lib/firebase";
import type { OverviewResponse, StreamItem } from "../lib/api-client";

interface FirebaseContextValue {
  user: User | null;
  authReady: boolean;
  isAdmin: boolean;
  syncing: boolean;
  cloudError: string | null;
  privateProfile: UserPrivateProfileDoc | null;
  favorites: UserFavoriteStreamDoc[];
  presets: UserPlaylistPresetDoc[];
  snapshots: SystemSnapshotDoc[];
  loginWithGoogle: () => Promise<User>;
  logoutCloud: () => Promise<void>;
  refreshCloudData: () => Promise<void>;
  isStreamFavorited: (streamId: string) => boolean;
  toggleFavoriteStream: (stream: StreamItem) => Promise<"added" | "removed">;
  deleteFavoriteById: (favId: string) => Promise<void>;
  createPlaylistPreset: (input: {
    name: string;
    filterType: PresetFilterType;
    qualityFilter: PreferredQuality;
    broadcasterFilter?: string;
  }) => Promise<UserPlaylistPresetDoc>;
  deletePlaylistPreset: (presetId: string) => Promise<void>;
  savePrivatePreferences: (patch: {
    preferredQuality: PreferredQuality;
    whatsappWebhookUrl?: string;
  }) => Promise<void>;
  syncAdminSnapshot: (overview: OverviewResponse, summaryText: string, healthScore?: number) => Promise<SystemSnapshotDoc>;
  removeAdminSnapshot: (snapshotId: string) => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

function extractCleanError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.error === "string") return parsed.error;
  } catch {
    // ignore JSON parse failure
  }
  return raw;
}

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [privateProfile, setPrivateProfile] = useState<UserPrivateProfileDoc | null>(null);
  const [favorites, setFavorites] = useState<UserFavoriteStreamDoc[]>([]);
  const [presets, setPresets] = useState<UserPlaylistPresetDoc[]>([]);
  const [snapshots, setSnapshots] = useState<SystemSnapshotDoc[]>([]);

  const loadCloudDataForUser = useCallback(async (currentUser: User | null) => {
    if (!currentUser || !currentUser.emailVerified) {
      setIsAdmin(false);
      setPrivateProfile(null);
      setFavorites([]);
      setPresets([]);
      setSnapshots([]);
      return;
    }

    setSyncing(true);
    setCloudError(null);
    try {
      await ensureUserCloudProfiles(currentUser);
      const adminStatus = await checkIsFirebaseAdmin(currentUser);
      setIsAdmin(adminStatus);

      const [priv, favs, prs, snaps] = await Promise.all([
        getUserPrivateProfile(currentUser.uid),
        listUserFavorites(currentUser.uid),
        listUserPlaylistPresets(currentUser.uid),
        adminStatus ? listAdminSystemSnapshots() : Promise.resolve([]),
      ]);
      setPrivateProfile(priv);
      setFavorites(favs);
      setPresets(prs);
      setSnapshots(snaps);
    } catch (err) {
      setCloudError(extractCleanError(err));
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      void loadCloudDataForUser(nextUser);
    });
    return () => unsub();
  }, [loadCloudDataForUser]);

  const loginWithGoogle = async () => {
    setCloudError(null);
    const signedUser = await signInWithGoogle();
    return signedUser;
  };

  const logoutCloud = async () => {
    await signOutFirebase();
  };

  const refreshCloudData = async () => {
    await loadCloudDataForUser(user);
  };

  const isStreamFavorited = (streamId: string) => {
    const sanitized = sanitizeFirestoreId(streamId, "strm");
    const favId = sanitizeFirestoreId(`fav_${sanitized}`, "fav");
    return favorites.some((f) => f.id === favId || f.streamId === sanitized);
  };

  const toggleFavoriteStream = async (stream: StreamItem): Promise<"added" | "removed"> => {
    if (!user || !user.emailVerified) {
      throw new Error("Favorileri buluta kaydetmek için önce Google ile giriş yapın.");
    }
    const sanitized = sanitizeFirestoreId(stream.id || stream.title || "stream", "strm");
    const favId = sanitizeFirestoreId(`fav_${sanitized}`, "fav");
    const existing = favorites.find((f) => f.id === favId || f.streamId === sanitized);
    if (existing) {
      await removeUserFavorite(user.uid, existing.id);
      setFavorites((prev) => prev.filter((f) => f.id !== existing.id));
      return "removed";
    }
    const created = await addUserFavorite(user, stream);
    setFavorites((prev) => [created, ...prev.filter((f) => f.id !== created.id)].slice(0, 50));
    return "added";
  };

  const deleteFavoriteById = async (favId: string) => {
    if (!user) return;
    await removeUserFavorite(user.uid, favId);
    setFavorites((prev) => prev.filter((f) => f.id !== favId));
  };

  const createPlaylistPreset = async (input: {
    name: string;
    filterType: PresetFilterType;
    qualityFilter: PreferredQuality;
    broadcasterFilter?: string;
  }) => {
    if (!user || !user.emailVerified) {
      throw new Error("Önayar kaydetmek için Google ile giriş yapın.");
    }
    const created = await saveUserPlaylistPreset(user, input);
    setPresets((prev) => [created, ...prev].slice(0, 30));
    return created;
  };

  const deletePlaylistPreset = async (presetId: string) => {
    if (!user) return;
    await deleteUserPlaylistPreset(user.uid, presetId);
    setPresets((prev) => prev.filter((p) => p.id !== presetId));
  };

  const savePrivatePreferences = async (patch: {
    preferredQuality: PreferredQuality;
    whatsappWebhookUrl?: string;
  }) => {
    if (!user || !user.emailVerified) {
      throw new Error("Tercihleri güncellemek için Google ile giriş yapın.");
    }
    await updateUserPrivateSettings(user, patch);
    setPrivateProfile((prev) => ({
      uid: sanitizeFirestoreId(user.uid, "user"),
      email: user.email || prev?.email || "",
      preferredQuality: patch.preferredQuality,
      whatsappWebhookUrl: (patch.whatsappWebhookUrl || "").trim(),
    }));
  };

  const syncAdminSnapshot = async (overview: OverviewResponse, summaryText: string, healthScore = 100) => {
    if (!user || !isAdmin) {
      throw new Error("Sistem anlık görüntüsü yalnızca doğrulanmış yönetici tarafından kaydedilebilir.");
    }
    const created = await saveAdminSystemSnapshot(user, overview, summaryText, healthScore);
    setSnapshots((prev) => [created, ...prev].slice(0, 15));
    return created;
  };

  const removeAdminSnapshot = async (snapshotId: string) => {
    if (!user || !isAdmin) return;
    await deleteAdminSystemSnapshot(snapshotId);
    setSnapshots((prev) => prev.filter((s) => s.id !== snapshotId));
  };

  return (
    <FirebaseContext.Provider
      value={{
        user,
        authReady,
        isAdmin,
        syncing,
        cloudError,
        privateProfile,
        favorites,
        presets,
        snapshots,
        loginWithGoogle,
        logoutCloud,
        refreshCloudData,
        isStreamFavorited,
        toggleFavoriteStream,
        deleteFavoriteById,
        createPlaylistPreset,
        deletePlaylistPreset,
        savePrivatePreferences,
        syncAdminSnapshot,
        removeAdminSnapshot,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebase(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error("useFirebase must be used inside FirebaseProvider");
  }
  return ctx;
}
