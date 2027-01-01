import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronRight,
  Clock,
  Copy,
  Disc3,
  ExternalLink,
  Heart,
  Library,
  ListMusic,
  Loader2,
  LogOut,
  Maximize2,
  Minimize2,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shuffle,
  SkipForward,
  Speaker,
  User,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  SPOTIFY_API,
  formatArtists,
  formatDuration,
  getDeviceKind,
  getDeviceLabel,
  type SpotifyAlbum,
  type SpotifyArtist,
  type SpotifyDevice,
  type SpotifyPlaybackState,
  type SpotifyPlaylist,
  type SpotifySearchResults,
  type SpotifyStatus,
  type SpotifyTrack,
} from '../lib/spotify';
import { Modal } from './Modal';
import { DeviceIcon, PlayerDeck } from './spotify/PlayerDeck';
import { TrackList, type TrackListItem } from './spotify/TrackList';

type SpotifyView =
  | 'playlists'
  | 'playlist'
  | 'album'
  | 'artist'
  | 'search'
  | 'liked'
  | 'recent'
  | 'queue'
  | 'devices';

type SearchFilter = 'all' | 'track' | 'album' | 'artist' | 'playlist';

const EMPTY_SEARCH: SpotifySearchResults = {
  tracks: [],
  albums: [],
  artists: [],
  playlists: [],
  hasMore: {},
  offset: 0,
  limit: 10,
};

export function SpotifyPage() {
  const [status, setStatus] = useState<SpotifyStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);

  const [tabletMode, setTabletMode] = useState(false);
  const [mobileDeckOpen, setMobileDeckOpen] = useState(false);

  const [view, setView] = useState<SpotifyView>('playlists');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Playback & Devices
  const [playback, setPlayback] = useState<SpotifyPlaybackState | null>(null);
  const [isCurrentLiked, setIsCurrentLiked] = useState(false);
  const [devices, setDevices] = useState<SpotifyDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [loadingDevices, setLoadingDevices] = useState(false);

  // Library / Playlists
  const [playlists, setPlaylists] = useState<SpotifyPlaylist[]>([]);
  const [playlistsTotal, setPlaylistsTotal] = useState(0);
  const [playlistsHasMore, setPlaylistsHasMore] = useState(false);
  const [loadingPlaylists, setLoadingPlaylists] = useState(false);

  // Active Playlist Detail
  const [activePlaylist, setActivePlaylist] = useState<SpotifyPlaylist | null>(null);
  const [playlistTracks, setPlaylistTracks] = useState<SpotifyTrack[]>([]);
  const [playlistHasMore, setPlaylistHasMore] = useState(false);
  const [playlistRestrictedMsg, setPlaylistRestrictedMsg] = useState('');
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Album / Artist Detail
  const [activeAlbum, setActiveAlbum] = useState<SpotifyAlbum | null>(null);
  const [albumTracks, setAlbumTracks] = useState<SpotifyTrack[]>([]);
  const [activeArtist, setActiveArtist] = useState<SpotifyArtist | null>(null);
  const [artistTopTracks, setArtistTopTracks] = useState<SpotifyTrack[]>([]);
  const [artistAlbums, setArtistAlbums] = useState<SpotifyAlbum[]>([]);

  // Liked / Recent / Queue
  const [likedTracks, setLikedTracks] = useState<{ track: SpotifyTrack; addedAt: string }[]>([]);
  const [likedTotal, setLikedTotal] = useState(0);
  const [likedHasMore, setLikedHasMore] = useState(false);
  const [recentTracks, setRecentTracks] = useState<{ track: SpotifyTrack; playedAt: string }[]>([]);
  const [queueCurrent, setQueueCurrent] = useState<SpotifyTrack | null>(null);
  const [queueItems, setQueueItems] = useState<SpotifyTrack[]>([]);

  // Track like lookup cache (uri -> saved)
  const [likedMap, setLikedMap] = useState<Record<string, boolean>>({});

  // Search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFilter, setSearchFilter] = useState<SearchFilter>('all');
  const [searchResults, setSearchResults] = useState<SpotifySearchResults>(EMPTY_SEARCH);
  const [searching, setSearching] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Modals
  const [createPlaylistOpen, setCreatePlaylistOpen] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [newPlaylistDesc, setNewPlaylistDesc] = useState('');
  const [newPlaylistPublic, setNewPlaylistPublic] = useState(false);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);

  const [addToPlaylistTrack, setAddToPlaylistTrack] = useState<SpotifyTrack | null>(null);
  const [addingToPlaylistId, setAddingToPlaylistId] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const playbackRef = useRef<SpotifyPlaybackState | null>(null);
  playbackRef.current = playback;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Read OAuth redirect query params once
  useEffect(() => {
    const url = new URL(window.location.href);
    const sp = url.searchParams.get('spotify');
    const spMsg = url.searchParams.get('spotify_msg');
    if (sp) {
      if (sp === 'connected') showToast('Spotify connected! Pick a device to play.');
      else if (sp === 'error') setError(spMsg || 'Spotify sign-in failed.');
      url.searchParams.delete('spotify');
      url.searchParams.delete('spotify_msg');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, [showToast]);

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    setError('');
    try {
      const data = await api.get<SpotifyStatus>(`${SPOTIFY_API}/status`);
      if (typeof data?.configured !== 'boolean') {
        setStatus(null);
        setError(
          'The backend did not return Spotify status yet. If you just deployed, wait a minute for the server to finish restarting and click Recheck.'
        );
        return;
      }
      setStatus(data);
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : 'Failed to load Spotify status.');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const checkLikesForTracks = useCallback(async (tracks: SpotifyTrack[]) => {
    const uris = [...new Set(tracks.map((t) => t.uri).filter(Boolean))].slice(0, 40);
    if (uris.length === 0) return;
    try {
      const data = await api.post<{ saved: Record<string, boolean> }>(
        `${SPOTIFY_API}/library/contains`,
        { uris }
      );
      setLikedMap((prev) => ({ ...prev, ...(data.saved || {}) }));
    } catch {
      // Ignore silent heart lookup errors
    }
  }, []);

  const refreshPlayer = useCallback(async () => {
    try {
      const data = await api.get<{ playback: SpotifyPlaybackState | null; isLiked: boolean }>(
        `${SPOTIFY_API}/player`
      );
      setPlayback(data.playback);
      setIsCurrentLiked(Boolean(data.isLiked));
      if (data.playback?.item?.uri) {
        setLikedMap((prev) => ({
          ...prev,
          [data.playback!.item!.uri]: Boolean(data.isLiked),
        }));
      }
      if (data.playback?.device?.id) {
        setSelectedDeviceId(data.playback.device.id);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (/reconnect|expired|revoked/i.test(msg)) setError(msg);
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    setLoadingDevices(true);
    try {
      const data = await api.get<{ devices: SpotifyDevice[] }>(`${SPOTIFY_API}/devices`);
      setDevices(data.devices);
      setSelectedDeviceId((prev) => {
        const active = data.devices.find((d) => d.isActive);
        if (active) return active.id;
        if (prev && data.devices.some((d) => d.id === prev)) return prev;
        return data.devices[0]?.id || '';
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not fetch Spotify devices.');
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  const loadPlaylists = useCallback(
    async (offset = 0) => {
      setLoadingPlaylists(true);
      try {
        const data = await api.get<{
          items: SpotifyPlaylist[];
          total: number;
          hasMore: boolean;
        }>(`${SPOTIFY_API}/playlists?limit=30&offset=${offset}`);
        setPlaylists((prev) =>
          offset === 0
            ? data.items
            : [...prev, ...data.items.filter((p) => !prev.some((x) => x.id === p.id))]
        );
        setPlaylistsTotal(data.total);
        setPlaylistsHasMore(data.hasMore);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load playlists.');
      } finally {
        setLoadingPlaylists(false);
      }
    },
    []
  );

  // Initial data load when connected
  useEffect(() => {
    if (!status?.connected) return;
    void refreshPlayer();
    void refreshDevices();
    void loadPlaylists(0);
  }, [status?.connected, refreshPlayer, refreshDevices, loadPlaylists]);

  // Smart visibility-aware polling (ultra light for 2GB RAM tablet)
  useEffect(() => {
    if (!status?.connected) return;
    let timer: number | undefined;
    let cancelled = false;

    const schedule = () => {
      if (cancelled) return;
      const hidden = document.visibilityState === 'hidden';
      if (hidden) return;
      const interval = playbackRef.current?.isPlaying ? 4000 : 15000;
      timer = window.setTimeout(async () => {
        await refreshPlayer();
        schedule();
      }, interval);
    };

    const onVisibility = () => {
      if (timer) window.clearTimeout(timer);
      if (document.visibilityState === 'visible') {
        void refreshPlayer();
        schedule();
      }
    };

    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [status?.connected, refreshPlayer]);

  // ---------------- VIEW LOADERS ----------------
  const openPlaylist = useCallback(
    async (pl: SpotifyPlaylist | string, offset = 0) => {
      const playlistId = typeof pl === 'string' ? pl : pl.id;
      setView('playlist');
      setLoadingDetail(true);
      setError('');
      if (offset === 0) {
        setPlaylistTracks([]);
        setPlaylistRestrictedMsg('');
        if (typeof pl !== 'string') setActivePlaylist(pl);
      }
      try {
        const [meta, itemsRes] = await Promise.all([
          offset === 0 && typeof pl === 'string'
            ? api.get<{ playlist: SpotifyPlaylist }>(`${SPOTIFY_API}/playlists/${playlistId}`)
            : Promise.resolve(null),
          api.get<{
            items: { track: SpotifyTrack; addedAt: string }[];
            hasMore: boolean;
            restricted?: boolean;
            message?: string;
          }>(`${SPOTIFY_API}/playlists/${playlistId}/items?limit=25&offset=${offset}`),
        ]);
        if (meta?.playlist) setActivePlaylist(meta.playlist);
        const tracks = itemsRes.items.map((x) => x.track);
        setPlaylistTracks((prev) => (offset === 0 ? tracks : [...prev, ...tracks]));
        setPlaylistHasMore(Boolean(itemsRes.hasMore));
        setPlaylistRestrictedMsg(itemsRes.restricted ? itemsRes.message || '' : '');
        void checkLikesForTracks(tracks);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load playlist.');
      } finally {
        setLoadingDetail(false);
      }
    },
    [checkLikesForTracks]
  );

  const openAlbum = useCallback(
    async (albumId: string) => {
      setView('album');
      setLoadingDetail(true);
      setError('');
      setAlbumTracks([]);
      try {
        const data = await api.get<{ album: SpotifyAlbum; tracks: SpotifyTrack[] }>(
          `${SPOTIFY_API}/albums/${albumId}`
        );
        setActiveAlbum(data.album);
        setAlbumTracks(data.tracks);
        void checkLikesForTracks(data.tracks);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load album.');
      } finally {
        setLoadingDetail(false);
      }
    },
    [checkLikesForTracks]
  );

  const openArtist = useCallback(
    async (artistId: string) => {
      setView('artist');
      setLoadingDetail(true);
      setError('');
      setArtistTopTracks([]);
      setArtistAlbums([]);
      try {
        const data = await api.get<{
          artist: SpotifyArtist;
          topTracks: SpotifyTrack[];
          albums: SpotifyAlbum[];
        }>(`${SPOTIFY_API}/artists/${artistId}`);
        setActiveArtist(data.artist);
        setArtistTopTracks(data.topTracks);
        setArtistAlbums(data.albums);
        void checkLikesForTracks(data.topTracks);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load artist.');
      } finally {
        setLoadingDetail(false);
      }
    },
    [checkLikesForTracks]
  );

  const loadLikedTracks = useCallback(
    async (offset = 0) => {
      setLoadingDetail(true);
      setError('');
      try {
        const data = await api.get<{
          items: { track: SpotifyTrack; addedAt: string }[];
          total: number;
          hasMore: boolean;
        }>(`${SPOTIFY_API}/library/tracks?limit=25&offset=${offset}`);
        setLikedTracks((prev) => (offset === 0 ? data.items : [...prev, ...data.items]));
        setLikedTotal(data.total);
        setLikedHasMore(data.hasMore);
        setLikedMap((prev) => {
          const next = { ...prev };
          for (const entry of data.items) next[entry.track.uri] = true;
          return next;
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load Liked Songs.');
      } finally {
        setLoadingDetail(false);
      }
    },
    []
  );

  const loadRecent = useCallback(async () => {
    setLoadingDetail(true);
    setError('');
    try {
      const data = await api.get<{ items: { track: SpotifyTrack; playedAt: string }[] }>(
        `${SPOTIFY_API}/player/recently-played?limit=20`
      );
      setRecentTracks(data.items);
      void checkLikesForTracks(data.items.map((x) => x.track));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load recently played tracks.');
    } finally {
      setLoadingDetail(false);
    }
  }, [checkLikesForTracks]);

  const loadQueue = useCallback(async () => {
    setLoadingDetail(true);
    setError('');
    try {
      const data = await api.get<{
        currentlyPlaying: SpotifyTrack | null;
        queue: SpotifyTrack[];
      }>(`${SPOTIFY_API}/player/queue`);
      setQueueCurrent(data.currentlyPlaying);
      setQueueItems(data.queue);
      void checkLikesForTracks(data.queue);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load queue.');
    } finally {
      setLoadingDetail(false);
    }
  }, [checkLikesForTracks]);

  const navigateView = useCallback(
    (next: SpotifyView) => {
      setView(next);
      setError('');
      if (next === 'liked') void loadLikedTracks(0);
      else if (next === 'recent') void loadRecent();
      else if (next === 'queue') void loadQueue();
      else if (next === 'devices') void refreshDevices();
      else if (next === 'search') {
        window.setTimeout(() => searchInputRef.current?.focus(), 60);
      }
    },
    [loadLikedTracks, loadRecent, loadQueue, refreshDevices]
  );

  // ---------------- SEARCH (DEBOUNCED, LIMIT=10 FOR 2026 API) ----------------
  const runSearch = useCallback(
    async (query: string, filter: SearchFilter, offset = 0) => {
      const clean = query.trim();
      if (!clean) {
        setSearchResults(EMPTY_SEARCH);
        return;
      }
      setSearching(true);
      setError('');
      const typeParam = filter === 'all' ? 'track,album,artist,playlist' : filter;
      try {
        const data = await api.get<SpotifySearchResults>(
          `${SPOTIFY_API}/search?q=${encodeURIComponent(clean)}&type=${typeParam}&limit=10&offset=${offset}`
        );
        setSearchResults((prev) =>
          offset === 0
            ? data
            : {
                tracks: [...prev.tracks, ...data.tracks],
                albums: [...prev.albums, ...data.albums],
                artists: [...prev.artists, ...data.artists],
                playlists: [...prev.playlists, ...data.playlists],
                hasMore: data.hasMore,
                offset: data.offset,
                limit: data.limit,
              }
        );
        if (data.tracks.length > 0) void checkLikesForTracks(data.tracks);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Search failed.');
      } finally {
        setSearching(false);
      }
    },
    [checkLikesForTracks]
  );

  useEffect(() => {
    if (view !== 'search') return;
    const clean = searchQuery.trim();
    if (!clean) {
      setSearchResults(EMPTY_SEARCH);
      return;
    }
    const t = window.setTimeout(() => {
      void runSearch(clean, searchFilter, 0);
    }, 350);
    return () => window.clearTimeout(t);
  }, [searchQuery, searchFilter, view, runSearch]);

  // ---------------- PLAYBACK ACTIONS ----------------
  const targetDeviceId = useCallback(() => {
    if (playbackRef.current?.device?.id) return playbackRef.current.device.id;
    return selectedDeviceId || undefined;
  }, [selectedDeviceId]);

  const schedulePlayerRefresh = useCallback(
    (delayMs = 350) => {
      window.setTimeout(() => void refreshPlayer(), delayMs);
    },
    [refreshPlayer]
  );

  const handlePlayBody = useCallback(
    async (payload: { contextUri?: string; uris?: string[]; offset?: { uri?: string; position?: number } }) => {
      setBusyAction('play');
      setError('');
      try {
        await api.post(`${SPOTIFY_API}/player/play`, {
          deviceId: targetDeviceId(),
          ...payload,
        });
        schedulePlayerRefresh(400);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not start playback.');
      } finally {
        setBusyAction(null);
      }
    },
    [targetDeviceId, schedulePlayerRefresh]
  );

  const handleTogglePlay = useCallback(async () => {
    const currentlyPlaying = Boolean(playbackRef.current?.isPlaying);
    setBusyAction(currentlyPlaying ? 'pause' : 'play');
    setError('');
    try {
      await api.post(`${SPOTIFY_API}/player/${currentlyPlaying ? 'pause' : 'play'}`, {
        deviceId: targetDeviceId(),
      });
      setPlayback((prev) => (prev ? { ...prev, isPlaying: !currentlyPlaying } : prev));
      schedulePlayerRefresh(400);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Playback control failed.');
    } finally {
      setBusyAction(null);
    }
  }, [targetDeviceId, schedulePlayerRefresh]);

  const handleNext = useCallback(async () => {
    setError('');
    try {
      await api.post(`${SPOTIFY_API}/player/next`, { deviceId: targetDeviceId() });
      schedulePlayerRefresh(450);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not skip track.');
    }
  }, [targetDeviceId, schedulePlayerRefresh]);

  const handlePrevious = useCallback(async () => {
    setError('');
    try {
      await api.post(`${SPOTIFY_API}/player/previous`, { deviceId: targetDeviceId() });
      schedulePlayerRefresh(450);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not go to previous track.');
    }
  }, [targetDeviceId, schedulePlayerRefresh]);

  const handleSeek = useCallback(
    async (positionMs: number) => {
      try {
        await api.post(`${SPOTIFY_API}/player/seek`, {
          deviceId: targetDeviceId(),
          positionMs,
        });
        schedulePlayerRefresh(300);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not seek track.');
      }
    },
    [targetDeviceId, schedulePlayerRefresh]
  );

  const handleVolume = useCallback(
    async (volumePercent: number) => {
      try {
        await api.post(`${SPOTIFY_API}/player/volume`, {
          deviceId: targetDeviceId(),
          volumePercent,
        });
        setPlayback((prev) =>
          prev?.device
            ? { ...prev, device: { ...prev.device, volumePercent } }
            : prev
        );
        setDevices((prev) =>
          prev.map((d) =>
            d.id === targetDeviceId() ? { ...d, volumePercent } : d
          )
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not set volume.');
      }
    },
    [targetDeviceId]
  );

  const handleToggleShuffle = useCallback(async () => {
    const next = !playbackRef.current?.shuffleState;
    try {
      await api.post(`${SPOTIFY_API}/player/shuffle`, {
        deviceId: targetDeviceId(),
        state: next,
      });
      setPlayback((prev) => (prev ? { ...prev, shuffleState: next } : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not toggle shuffle.');
    }
  }, [targetDeviceId]);

  const handleCycleRepeat = useCallback(async () => {
    const cur = playbackRef.current?.repeatState || 'off';
    const next = cur === 'off' ? 'context' : cur === 'context' ? 'track' : 'off';
    try {
      await api.post(`${SPOTIFY_API}/player/repeat`, {
        deviceId: targetDeviceId(),
        state: next,
      });
      setPlayback((prev) => (prev ? { ...prev, repeatState: next } : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change repeat mode.');
    }
  }, [targetDeviceId]);

  const handleTransferDevice = useCallback(
    async (deviceId: string, startPlay: boolean) => {
      setBusyAction(`device:${deviceId}`);
      setError('');
      try {
        await api.post(`${SPOTIFY_API}/player/transfer`, { deviceId, play: startPlay });
        setSelectedDeviceId(deviceId);
        const chosen = devices.find((d) => d.id === deviceId);
        showToast(chosen ? `Switched to ${chosen.name}` : 'Playback transferred');
        window.setTimeout(() => {
          void refreshDevices();
          void refreshPlayer();
        }, 500);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not switch device.');
      } finally {
        setBusyAction(null);
      }
    },
    [devices, refreshDevices, refreshPlayer, showToast]
  );

  const handleToggleLike = useCallback(
    async (track: SpotifyTrack, nextSaved: boolean) => {
      setLikedMap((prev) => ({ ...prev, [track.uri]: nextSaved }));
      if (playbackRef.current?.item?.uri === track.uri) setIsCurrentLiked(nextSaved);
      try {
        if (nextSaved) {
          await api.put(`${SPOTIFY_API}/library/save`, { uri: track.uri });
          showToast('Saved to Liked Songs');
        } else {
          await api.del(`${SPOTIFY_API}/library/save?uri=${encodeURIComponent(track.uri)}`);
          showToast('Removed from Liked Songs');
        }
      } catch (e) {
        setLikedMap((prev) => ({ ...prev, [track.uri]: !nextSaved }));
        if (playbackRef.current?.item?.uri === track.uri) setIsCurrentLiked(!nextSaved);
        setError(e instanceof Error ? e.message : 'Could not update Liked Songs.');
      }
    },
    [showToast]
  );

  const handleAddToQueue = useCallback(
    async (track: SpotifyTrack) => {
      try {
        await api.post(`${SPOTIFY_API}/player/queue`, {
          uri: track.uri,
          deviceId: targetDeviceId(),
        });
        showToast(`Queued "${track.name}"`);
        if (view === 'queue') window.setTimeout(() => void loadQueue(), 400);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not add track to queue.');
      }
    },
    [targetDeviceId, showToast, view, loadQueue]
  );

  const handleCreatePlaylist = async () => {
    const name = newPlaylistName.trim();
    if (!name) return;
    setCreatingPlaylist(true);
    setError('');
    try {
      const res = await api.post<{ playlist: SpotifyPlaylist }>(`${SPOTIFY_API}/playlists`, {
        name,
        description: newPlaylistDesc.trim(),
        isPublic: newPlaylistPublic,
      });
      setPlaylists((prev) => [res.playlist, ...prev]);
      setPlaylistsTotal((n) => n + 1);
      setCreatePlaylistOpen(false);
      setNewPlaylistName('');
      setNewPlaylistDesc('');
      setNewPlaylistPublic(false);
      showToast(`Created "${res.playlist.name}"`);
      void openPlaylist(res.playlist);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create playlist.');
    } finally {
      setCreatingPlaylist(false);
    }
  };

  const handleAddTrackToPlaylist = async (playlist: SpotifyPlaylist) => {
    if (!addToPlaylistTrack) return;
    setAddingToPlaylistId(playlist.id);
    setError('');
    try {
      await api.post(`${SPOTIFY_API}/playlists/${playlist.id}/items`, {
        uris: [addToPlaylistTrack.uri],
      });
      setPlaylists((prev) =>
        prev.map((p) => (p.id === playlist.id ? { ...p, totalTracks: p.totalTracks + 1 } : p))
      );
      showToast(`Added to "${playlist.name}"`);
      setAddToPlaylistTrack(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add track to playlist.');
    } finally {
      setAddingToPlaylistId(null);
    }
  };

  const handleRemoveFromPlaylist = useCallback(
    async (track: SpotifyTrack) => {
      if (!activePlaylist) return;
      try {
        await api.del(`${SPOTIFY_API}/playlists/${activePlaylist.id}/items`, {
          uri: track.uri,
        });
        setPlaylistTracks((prev) => prev.filter((t) => t.uri !== track.uri));
        setActivePlaylist((prev) =>
          prev ? { ...prev, totalTracks: Math.max(0, prev.totalTracks - 1) } : prev
        );
        showToast(`Removed "${track.name}"`);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not remove track.');
      }
    },
    [activePlaylist, showToast]
  );

  // Keyboard shortcuts (ignored while typing)
  useEffect(() => {
    if (!status?.connected) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      if (e.key === 'Escape' && tabletMode && !createPlaylistOpen && !addToPlaylistTrack && !disconnectOpen && !mobileDeckOpen) {
        setTabletMode(false);
        return;
      }
      if (e.key === '/') {
        e.preventDefault();
        navigateView('search');
      } else if (e.code === 'Space') {
        e.preventDefault();
        void handleTogglePlay();
      } else if (e.shiftKey && e.key === 'ArrowRight') {
        e.preventDefault();
        void handleNext();
      } else if (e.shiftKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        void handlePrevious();
      } else if (e.key === 'ArrowRight' && playbackRef.current) {
        e.preventDefault();
        void handleSeek(playbackRef.current.progressMs + 10_000);
      } else if (e.key === 'ArrowLeft' && playbackRef.current) {
        e.preventDefault();
        void handleSeek(Math.max(0, playbackRef.current.progressMs - 10_000));
      } else if (e.key.toLowerCase() === 's') {
        void handleToggleShuffle();
      } else if (e.key.toLowerCase() === 'r') {
        void handleCycleRepeat();
      } else if (e.key.toLowerCase() === 'm') {
        const curVol = playbackRef.current?.device?.volumePercent;
        if (typeof curVol === 'number') {
          void handleVolume(curVol > 0 ? 0 : 50);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    status?.connected,
    tabletMode,
    createPlaylistOpen,
    addToPlaylistTrack,
    disconnectOpen,
    mobileDeckOpen,
    navigateView,
    handleTogglePlay,
    handleNext,
    handlePrevious,
    handleSeek,
    handleToggleShuffle,
    handleCycleRepeat,
    handleVolume,
  ]);

  // ---------------- CONNECT / DISCONNECT ----------------
  const handleConnect = async () => {
    setConnecting(true);
    setError('');
    try {
      const data = await api.post<{ url: string }>(`${SPOTIFY_API}/connect`);
      window.location.href = data.url;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start Spotify sign-in.');
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await api.post(`${SPOTIFY_API}/disconnect`);
      setDisconnectOpen(false);
      setPlayback(null);
      setDevices([]);
      setPlaylists([]);
      await loadStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not disconnect Spotify.');
    }
  };

  const displayRedirectUri =
    status?.redirectUri ||
    (typeof window !== 'undefined'
      ? `${window.location.origin}/api/integrations/spotify/callback`
      : 'https://dayos-cockpit.onrender.com/api/integrations/spotify/callback');

  const copyRedirectUri = () => {
    if (!displayRedirectUri) return;
    navigator.clipboard?.writeText(displayRedirectUri).then(() => {
      setCopiedUri(true);
      window.setTimeout(() => setCopiedUri(false), 1800);
    });
  };

  // ---------------- MEMOIZED TRACK LISTS ----------------
  const playlistListItems = useMemo<TrackListItem[]>(
    () =>
      playlistTracks.map((t, i) => ({
        key: `${t.uri}-${i}`,
        track: t,
      })),
    [playlistTracks]
  );
  const albumListItems = useMemo<TrackListItem[]>(
    () => albumTracks.map((t, i) => ({ key: `${t.uri}-${i}`, track: t })),
    [albumTracks]
  );
  const artistTopListItems = useMemo<TrackListItem[]>(
    () => artistTopTracks.map((t, i) => ({ key: `${t.uri}-${i}`, track: t })),
    [artistTopTracks]
  );
  const likedListItems = useMemo<TrackListItem[]>(
    () => likedTracks.map((x, i) => ({ key: `${x.track.uri}-${i}`, track: x.track })),
    [likedTracks]
  );
  const recentListItems = useMemo<TrackListItem[]>(
    () =>
      recentTracks.map((x, i) => ({
        key: `${x.track.uri}-${x.playedAt}-${i}`,
        track: x.track,
        playedAt: x.playedAt,
      })),
    [recentTracks]
  );
  const queueListItems = useMemo<TrackListItem[]>(
    () => queueItems.map((t, i) => ({ key: `${t.uri}-q-${i}`, track: t })),
    [queueItems]
  );
  const searchTrackItems = useMemo<TrackListItem[]>(
    () => searchResults.tracks.map((t, i) => ({ key: `${t.uri}-s-${i}`, track: t })),
    [searchResults.tracks]
  );

  const isOwnedPlaylist = Boolean(
    activePlaylist &&
      status?.account &&
      (activePlaylist.ownerId === status.account.id || activePlaylist.collaborative)
  );
  const ownedPlaylists = useMemo(
    () =>
      playlists.filter(
        (p) => !status?.account || p.ownerId === status.account.id || p.collaborative
      ),
    [playlists, status?.account]
  );

  const currentTrackUri = playback?.item?.uri;
  const isPlaying = Boolean(playback?.isPlaying);

  // ---------------- LOADING & SETUP STATES ----------------
  if (loadingStatus) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center font-mono text-xs text-zinc-500">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Loading Spotify Connect...
      </div>
    );
  }

  if (!status?.configured) {
    return (
      <div className="mx-auto max-w-2xl space-y-5 rounded-2xl border border-white/[0.08] bg-[#0a0a0d] p-6 sm:p-8">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1DB954]/15 text-[#1DB954]">
            <Music2 className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
              Spotify Connect Setup
            </h1>
            <p className="text-xs text-zinc-400">
              One-time server setup for Alexa, laptop, and phone playback.
            </p>
          </div>
        </div>

        <ol className="space-y-3 text-sm leading-relaxed text-zinc-300">
          <li>
            1. Open the{' '}
            <a
              href="https://developer.spotify.com/dashboard"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[#1DB954] hover:underline"
            >
              Spotify Developer Dashboard <ExternalLink className="h-3 w-3" />
            </a>{' '}
            and create an app (select <strong>Web API</strong>).
          </li>
          <li className="space-y-1.5">
            <span>2. Add this exact Redirect URI in your Spotify app settings:</span>
            <div className="flex items-center gap-2 rounded-xl border border-white/[0.1] bg-[#050506] px-3 py-2 font-mono text-xs text-zinc-200">
              <span className="min-w-0 flex-1 select-all truncate">{displayRedirectUri}</span>
              <button
                type="button"
                onClick={copyRedirectUri}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/[0.1] bg-white/[0.06] px-2 py-1 text-[11px] hover:bg-white/[0.12]"
              >
                {copiedUri ? <Check className="h-3 w-3 text-[#1DB954]" /> : <Copy className="h-3 w-3" />}
                {copiedUri ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="text-[11px] text-zinc-500">
              Tip: for local development, Spotify requires <code className="text-zinc-300">http://127.0.0.1:3001/api/integrations/spotify/callback</code> instead of <code className="text-zinc-300">localhost</code>.
            </p>
          </li>
          <li>
            3. Add these environment variables to your server (Render or <code className="text-zinc-300">.env</code>):
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(status?.missingConfig?.length
                ? status.missingConfig
                : ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET', 'SPOTIFY_REDIRECT_URI']
              ).map((name) => (
                <code
                  key={name}
                  className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 font-mono text-[11px] text-amber-200"
                >
                  {name}
                </code>
              ))}
            </div>
          </li>
        </ol>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="button"
          onClick={() => void loadStatus()}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/[0.12] bg-[#14141a] px-4 text-sm font-medium text-zinc-100 hover:border-white/25"
        >
          <RefreshCw className="h-4 w-4" />
          Recheck Configuration
        </button>
      </div>
    );
  }

  if (!status.connected) {
    return (
      <div className="mx-auto max-w-2xl space-y-6 rounded-2xl border border-white/[0.08] bg-[#0a0a0d] p-6 sm:p-8">
        <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-[#1DB954]/15 text-[#1DB954]">
            <Music2 className="h-8 w-8" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
              Connect Spotify Premium
            </h1>
            <p className="mt-1 text-sm text-zinc-400">
              Ultra-light remote deck for your playlists, song search, queue, and playback on Alexa, laptop, or phone.
            </p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {[
            { label: 'Multi-Device', desc: 'Switch between Alexa, laptop, and phone in one tap' },
            { label: 'Full Library', desc: 'Playlists, Liked Songs, Recent, Queue & Search' },
            { label: '2GB RAM Friendly', desc: 'Zero heavy SDK or blur layers — pure OLED deck' },
          ].map((item) => (
            <div
              key={item.label}
              className="rounded-xl border border-white/[0.07] bg-[#101015] p-3.5"
            >
              <p className="text-xs font-semibold text-zinc-100">{item.label}</p>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">{item.desc}</p>
            </div>
          ))}
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="button"
          disabled={connecting}
          onClick={() => void handleConnect()}
          className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-full bg-[#1DB954] px-7 text-sm font-semibold text-black transition-colors hover:bg-[#22c95d] active:scale-[0.98] disabled:opacity-60"
        >
          {connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Music2 className="h-4 w-4" />}
          {connecting ? 'Redirecting to Spotify...' : 'Connect Spotify Account'}
        </button>
      </div>
    );
  }

  // ---------------- CONNECTED TABLET DECK ----------------
  const navItems: { key: SpotifyView; label: string; icon: typeof Music2 }[] = [
    { key: 'playlists', label: 'Playlists', icon: Library },
    { key: 'search', label: 'Search', icon: Search },
    { key: 'liked', label: 'Liked Songs', icon: Heart },
    { key: 'recent', label: 'Recent', icon: Clock },
    { key: 'queue', label: 'Queue', icon: ListMusic },
    { key: 'devices', label: 'Devices', icon: Speaker },
  ];

  const handlePlayTrackFromList = (list: SpotifyTrack[], index: number, contextUri?: string) => {
    const chosen = list[index];
    if (!chosen) return;
    if (contextUri) {
      void handlePlayBody({ contextUri, offset: { uri: chosen.uri } });
    } else {
      const uris = list.slice(index, index + 40).map((t) => t.uri).filter(Boolean);
      void handlePlayBody({ uris });
    }
  };

  return (
    <div
      className={
        tabletMode
          ? 'fixed inset-0 z-40 flex flex-col bg-[#050506] p-3 text-zinc-100 sm:p-4'
          : 'space-y-4 pb-24 xl:pb-4'
      }
    >
      {/* Top Compact Header Bar */}
      <header className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/[0.08] bg-[#0a0a0d] px-3.5 py-2.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#1DB954]/15 text-[#1DB954]">
            <Music2 className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-zinc-100 sm:text-base">
              Spotify Connect
            </h1>
            <p className="truncate font-mono text-[10px] text-zinc-500">
              {status.account?.displayName}
              {status.account?.product ? ` · ${status.account.product}` : ''}
              {playback?.device ? ` · ${playback.device.name}` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => navigateView('search')}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/[0.09] bg-[#121217] px-3 text-xs font-medium text-zinc-200 hover:border-white/25 active:scale-95"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Search</span>
          </button>

          <button
            type="button"
            onClick={() => setTabletMode((m) => !m)}
            title={tabletMode ? 'Exit Tablet Fullscreen' : 'Open Tablet Fullscreen Mode'}
            className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors active:scale-95 ${
              tabletMode
                ? 'border-[#1DB954]/40 bg-[#1DB954]/12 text-[#1DB954]'
                : 'border-white/[0.09] bg-[#121217] text-zinc-200 hover:border-white/25'
            }`}
          >
            {tabletMode ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{tabletMode ? 'Exit Fullscreen' : 'Tablet Mode'}</span>
          </button>

          <button
            type="button"
            onClick={() => setDisconnectOpen(true)}
            title="Disconnect Spotify"
            aria-label="Disconnect Spotify"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.08] bg-[#121217] text-zinc-400 hover:border-rose-500/30 hover:text-rose-300 active:scale-95"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Error / Toast banners */}
      {error && (
        <div
          role="alert"
          className="mb-3 flex shrink-0 items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => setError('')}
            aria-label="Dismiss error"
            className="rounded p-1 hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main 3-Pane Tablet Cockpit Layout */}
      <div
        className={`grid min-h-0 flex-1 grid-cols-1 gap-3 xl:grid-cols-[240px_minmax(0,1fr)_360px] 2xl:grid-cols-[260px_minmax(0,1fr)_400px] ${
          tabletMode ? 'h-full overflow-hidden' : ''
        }`}
      >
        {/* LEFT RAIL: Library & Playlists */}
        <aside
          className={`flex flex-col gap-3 rounded-2xl border border-white/[0.08] bg-[#0a0a0d] p-3 ${
            tabletMode ? 'min-h-0 overflow-hidden' : ''
          }`}
        >
          <nav className="grid grid-cols-3 gap-1.5 sm:grid-cols-6 xl:grid-cols-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active =
                view === item.key ||
                (item.key === 'playlists' && (view === 'playlist' || view === 'album' || view === 'artist'));
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigateView(item.key)}
                  className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-2.5 text-xs font-medium transition-colors active:scale-[0.98] xl:justify-start xl:px-3 xl:text-sm ${
                    active
                      ? 'border-[#1DB954]/35 bg-[#1DB954]/12 text-[#1DB954]'
                      : 'border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                  {item.key === 'devices' && devices.length > 0 && (
                    <span className="ml-auto hidden rounded-full bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 xl:inline">
                      {devices.length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Scrollable Playlist shortcuts (desktop/tablet landscape rail) */}
          <div className="hidden min-h-0 flex-1 flex-col border-t border-white/[0.07] pt-3 xl:flex">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Playlists ({playlistsTotal || playlists.length})
              </span>
              <button
                type="button"
                onClick={() => setCreatePlaylistOpen(true)}
                title="Create playlist"
                aria-label="Create playlist"
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.08] bg-[#121217] text-zinc-300 hover:border-white/25 hover:text-white"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
              {playlists.map((pl) => {
                const active = view === 'playlist' && activePlaylist?.id === pl.id;
                return (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => void openPlaylist(pl)}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors ${
                      active
                        ? 'bg-white/[0.09] text-zinc-50'
                        : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100'
                    }`}
                  >
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#16161c]">
                      {pl.imageSmall ? (
                        <img
                          src={pl.imageSmall}
                          alt=""
                          width={36}
                          height={36}
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <ListMusic className="h-4 w-4 text-zinc-500" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium">{pl.name}</p>
                      <p className="truncate text-[10px] text-zinc-500">{pl.totalTracks} tracks</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        {/* CENTER STAGE: Active Browser View */}
        <main
          className={`flex min-h-0 flex-col rounded-2xl border border-white/[0.08] bg-[#0a0a0d] p-4 sm:p-5 ${
            tabletMode ? 'overflow-y-auto' : 'min-h-[520px]'
          }`}
        >
          {/* PLAYLISTS GRID */}
          {view === 'playlists' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-semibold text-zinc-50">Your Playlists</h2>
                  <p className="text-xs text-zinc-500">
                    {playlistsTotal || playlists.length} playlists in your Spotify library
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadPlaylists(0)}
                    disabled={loadingPlaylists}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/[0.1] bg-[#121217] px-3 text-xs font-medium text-zinc-200 hover:border-white/25"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingPlaylists ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreatePlaylistOpen(true)}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#1DB954] px-3.5 text-xs font-semibold text-black hover:bg-[#22c95d] active:scale-95"
                  >
                    <Plus className="h-4 w-4" />
                    New Playlist
                  </button>
                </div>
              </div>

              {loadingPlaylists && playlists.length === 0 ? (
                <div className="flex h-48 items-center justify-center text-xs text-zinc-500">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading playlists...
                </div>
              ) : playlists.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/[0.1] px-4 py-12 text-center text-sm text-zinc-500">
                  No playlists yet. Create one or search for songs!
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-4">
                  {playlists.map((pl) => (
                    <div
                      key={pl.id}
                      className="group flex flex-col rounded-2xl border border-white/[0.07] bg-[#111116] p-3 transition-colors hover:border-white/[0.18]"
                    >
                      <button
                        type="button"
                        onClick={() => void openPlaylist(pl)}
                        className="relative aspect-square w-full overflow-hidden rounded-xl bg-[#18181f] text-left"
                      >
                        {pl.imageLarge || pl.imageSmall ? (
                          <img
                            src={pl.imageLarge || pl.imageSmall}
                            alt={pl.name}
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-zinc-600">
                            <ListMusic className="h-10 w-10" />
                          </div>
                        )}
                      </button>

                      <div className="mt-2.5 flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => void openPlaylist(pl)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="truncate text-sm font-semibold text-zinc-100">{pl.name}</p>
                          <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                            {pl.totalTracks} tracks{pl.ownerName ? ` · ${pl.ownerName}` : ''}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePlayBody({ contextUri: pl.uri })}
                          title={`Play ${pl.name}`}
                          aria-label={`Play ${pl.name}`}
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1DB954] text-black hover:bg-[#22c95d] active:scale-95"
                        >
                          <Play className="ml-0.5 h-4 w-4 fill-current" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {playlistsHasMore && (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    disabled={loadingPlaylists}
                    onClick={() => void loadPlaylists(playlists.length)}
                    className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/[0.1] bg-[#121217] px-5 text-xs font-medium text-zinc-200 hover:border-white/25"
                  >
                    {loadingPlaylists && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Load more playlists
                  </button>
                </div>
              )}
            </div>
          )}

          {/* PLAYLIST DETAIL */}
          {view === 'playlist' && activePlaylist && (
            <div className="space-y-4">
              <button
                type="button"
                onClick={() => setView('playlists')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-100"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back to Playlists
              </button>

              <div className="flex flex-col gap-4 rounded-2xl border border-white/[0.08] bg-[#101015] p-4 sm:flex-row sm:items-center">
                <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[#18181f] sm:h-28 sm:w-28">
                  {activePlaylist.imageLarge || activePlaylist.imageSmall ? (
                    <img
                      src={activePlaylist.imageLarge || activePlaylist.imageSmall}
                      alt={activePlaylist.name}
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <ListMusic className="h-10 w-10 text-zinc-500" />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <div>
                    <h2 className="truncate text-xl font-semibold text-zinc-50">
                      {activePlaylist.name}
                    </h2>
                    {activePlaylist.description && (
                      <p className="mt-0.5 line-clamp-2 text-xs text-zinc-400">
                        {activePlaylist.description}
                      </p>
                    )}
                    <p className="mt-1 font-mono text-[11px] text-zinc-500">
                      {activePlaylist.ownerName ? `${activePlaylist.ownerName} · ` : ''}
                      {activePlaylist.totalTracks} tracks
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handlePlayBody({ contextUri: activePlaylist.uri })}
                      className="inline-flex h-11 items-center gap-2 rounded-full bg-[#1DB954] px-5 text-sm font-semibold text-black hover:bg-[#22c95d] active:scale-95"
                    >
                      <Play className="h-4 w-4 fill-current" /> Play
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.post(`${SPOTIFY_API}/player/shuffle`, {
                          deviceId: targetDeviceId(),
                          state: true,
                        });
                        await handlePlayBody({ contextUri: activePlaylist.uri });
                      }}
                      className="inline-flex h-11 items-center gap-2 rounded-full border border-white/[0.12] bg-[#16161d] px-4 text-xs font-medium text-zinc-100 hover:border-white/25 active:scale-95"
                    >
                      <Shuffle className="h-4 w-4" /> Shuffle Play
                    </button>
                  </div>
                </div>
              </div>

              {playlistRestrictedMsg && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                  {playlistRestrictedMsg}
                </div>
              )}

              {loadingDetail && playlistTracks.length === 0 ? (
                <div className="flex h-40 items-center justify-center text-xs text-zinc-500">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading tracks...
                </div>
              ) : (
                !playlistRestrictedMsg && (
                  <>
                    <TrackList
                      items={playlistListItems}
                      currentTrackUri={currentTrackUri}
                      isPlaying={isPlaying}
                      likedMap={likedMap}
                      showRemove={isOwnedPlaylist}
                      emptyText="This playlist has no tracks yet. Search for songs to add!"
                      onPlay={(_track, idx) =>
                        handlePlayTrackFromList(playlistTracks, idx, activePlaylist.uri)
                      }
                      onToggleLike={handleToggleLike}
                      onAddToQueue={handleAddToQueue}
                      onAddToPlaylist={(t) => setAddToPlaylistTrack(t)}
                      onRemove={handleRemoveFromPlaylist}
                      onOpenAlbum={(id) => void openAlbum(id)}
                      onOpenArtist={(id) => void openArtist(id)}
                    />
                    {playlistHasMore && (
                      <div className="pt-2 text-center">
                        <button
                          type="button"
                          disabled={loadingDetail}
                          onClick={() => void openPlaylist(activePlaylist, playlistTracks.length)}
                          className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/[0.1] bg-[#121217] px-5 text-xs font-medium text-zinc-200 hover:border-white/25"
                        >
                          {loadingDetail && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          Load more tracks
                        </button>
                      </div>
                    )}
                  </>
                )
              )}
            </div>
          )}

          {/* ALBUM DETAIL */}
          {view === 'album' && (
            <div className="space-y-4">
              <button
                type="button"
                onClick={() => setView('search')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-100"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back
              </button>
              {activeAlbum && (
                <div className="flex flex-col gap-4 rounded-2xl border border-white/[0.08] bg-[#101015] p-4 sm:flex-row sm:items-center">
                  <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[#18181f]">
                    {activeAlbum.imageLarge || activeAlbum.imageSmall ? (
                      <img
                        src={activeAlbum.imageLarge || activeAlbum.imageSmall}
                        alt={activeAlbum.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Disc3 className="h-10 w-10 text-zinc-500" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <h2 className="truncate text-xl font-semibold text-zinc-50">
                      {activeAlbum.name}
                    </h2>
                    <p className="text-xs text-zinc-400">
                      {formatArtists(activeAlbum.artists)} · {activeAlbum.releaseDate.slice(0, 4)} · {activeAlbum.totalTracks} tracks
                    </p>
                    <button
                      type="button"
                      onClick={() => void handlePlayBody({ contextUri: activeAlbum.uri })}
                      className="inline-flex h-10 items-center gap-2 rounded-full bg-[#1DB954] px-5 text-xs font-semibold text-black hover:bg-[#22c95d]"
                    >
                      <Play className="h-4 w-4 fill-current" /> Play Album
                    </button>
                  </div>
                </div>
              )}
              {loadingDetail ? (
                <div className="flex h-40 items-center justify-center text-xs text-zinc-500">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading album...
                </div>
              ) : (
                <TrackList
                  items={albumListItems}
                  currentTrackUri={currentTrackUri}
                  isPlaying={isPlaying}
                  likedMap={likedMap}
                  onPlay={(_track, idx) =>
                    handlePlayTrackFromList(albumTracks, idx, activeAlbum?.uri)
                  }
                  onToggleLike={handleToggleLike}
                  onAddToQueue={handleAddToQueue}
                  onAddToPlaylist={(t) => setAddToPlaylistTrack(t)}
                  onOpenArtist={(id) => void openArtist(id)}
                />
              )}
            </div>
          )}

          {/* ARTIST DETAIL */}
          {view === 'artist' && (
            <div className="space-y-5">
              <button
                type="button"
                onClick={() => setView('search')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-100"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back
              </button>
              {activeArtist && (
                <div className="flex items-center gap-4 rounded-2xl border border-white/[0.08] bg-[#101015] p-4">
                  <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#18181f]">
                    {activeArtist.imageLarge || activeArtist.imageSmall ? (
                      <img
                        src={activeArtist.imageLarge || activeArtist.imageSmall}
                        alt={activeArtist.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <User className="h-9 w-9 text-zinc-500" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <h2 className="truncate text-2xl font-semibold text-zinc-50">
                      {activeArtist.name}
                    </h2>
                    <button
                      type="button"
                      onClick={() => void handlePlayBody({ contextUri: activeArtist.uri })}
                      className="inline-flex h-10 items-center gap-2 rounded-full bg-[#1DB954] px-5 text-xs font-semibold text-black hover:bg-[#22c95d]"
                    >
                      <Play className="h-4 w-4 fill-current" /> Play Artist
                    </button>
                  </div>
                </div>
              )}

              {artistTopTracks.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-zinc-200">Top Tracks</h3>
                  <TrackList
                    items={artistTopListItems}
                    currentTrackUri={currentTrackUri}
                    isPlaying={isPlaying}
                    likedMap={likedMap}
                    onPlay={(_track, idx) => handlePlayTrackFromList(artistTopTracks, idx)}
                    onToggleLike={handleToggleLike}
                    onAddToQueue={handleAddToQueue}
                    onAddToPlaylist={(t) => setAddToPlaylistTrack(t)}
                    onOpenAlbum={(id) => void openAlbum(id)}
                  />
                </div>
              )}

              {artistAlbums.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-zinc-200">Albums &amp; Singles</h3>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {artistAlbums.map((al) => (
                      <button
                        key={al.id}
                        type="button"
                        onClick={() => void openAlbum(al.id)}
                        className="rounded-xl border border-white/[0.07] bg-[#111116] p-2.5 text-left hover:border-white/20"
                      >
                        <div className="aspect-square overflow-hidden rounded-lg bg-[#18181f]">
                          {al.imageLarge || al.imageSmall ? (
                            <img
                              src={al.imageLarge || al.imageSmall}
                              alt={al.name}
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <Disc3 className="h-8 w-8 text-zinc-600" />
                          )}
                        </div>
                        <p className="mt-2 truncate text-xs font-semibold text-zinc-100">{al.name}</p>
                        <p className="text-[11px] text-zinc-500">{al.releaseDate.slice(0, 4)}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SEARCH */}
          {view === 'search' && (
            <div className="space-y-4">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search songs, artists, albums, or playlists..."
                  className="h-12 w-full rounded-xl border border-white/[0.1] bg-[#121217] pl-10 pr-10 text-sm text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-[#1DB954]/60"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-zinc-500 hover:bg-white/10 hover:text-zinc-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['all', 'All'],
                    ['track', 'Songs'],
                    ['album', 'Albums'],
                    ['artist', 'Artists'],
                    ['playlist', 'Playlists'],
                  ] as [SearchFilter, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSearchFilter(key)}
                    className={`min-h-[38px] rounded-full border px-4 text-xs font-medium transition-colors ${
                      searchFilter === key
                        ? 'border-[#1DB954]/50 bg-[#1DB954]/15 text-[#1DB954]'
                        : 'border-white/[0.08] bg-[#121217] text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {!searchQuery.trim() ? (
                <div className="rounded-xl border border-dashed border-white/[0.1] px-4 py-12 text-center text-sm text-zinc-500">
                  Type a song, artist, album, or playlist name to play on Alexa, laptop, or phone.
                </div>
              ) : searching && searchResults.tracks.length === 0 && searchResults.albums.length === 0 && searchResults.artists.length === 0 && searchResults.playlists.length === 0 ? (
                <div className="flex h-36 items-center justify-center text-xs text-zinc-500">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Searching Spotify...
                </div>
              ) : (
                <div className="space-y-6">
                  {(searchFilter === 'all' || searchFilter === 'track') && searchResults.tracks.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-zinc-200">Songs</h3>
                      <TrackList
                        items={searchTrackItems}
                        currentTrackUri={currentTrackUri}
                        isPlaying={isPlaying}
                        likedMap={likedMap}
                        onPlay={(_track, idx) => handlePlayTrackFromList(searchResults.tracks, idx)}
                        onToggleLike={handleToggleLike}
                        onAddToQueue={handleAddToQueue}
                        onAddToPlaylist={(t) => setAddToPlaylistTrack(t)}
                        onOpenAlbum={(id) => void openAlbum(id)}
                        onOpenArtist={(id) => void openArtist(id)}
                      />
                      {searchFilter === 'track' && searchResults.hasMore.track && (
                        <div className="pt-1 text-center">
                          <button
                            type="button"
                            disabled={searching}
                            onClick={() =>
                              void runSearch(searchQuery, 'track', searchResults.tracks.length)
                            }
                            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/[0.1] bg-[#121217] px-5 text-xs text-zinc-200 hover:border-white/25"
                          >
                            Load more songs
                          </button>
                        </div>
                      )}
                    </section>
                  )}

                  {(searchFilter === 'all' || searchFilter === 'artist') && searchResults.artists.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-zinc-200">Artists</h3>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {searchResults.artists.map((ar) => (
                          <button
                            key={ar.id}
                            type="button"
                            onClick={() => void openArtist(ar.id)}
                            className="flex flex-col items-center rounded-xl border border-white/[0.07] bg-[#111116] p-3 text-center hover:border-white/20"
                          >
                            <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-[#18181f]">
                              {ar.imageSmall ? (
                                <img
                                  src={ar.imageSmall}
                                  alt={ar.name}
                                  loading="lazy"
                                  decoding="async"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <User className="h-7 w-7 text-zinc-600" />
                              )}
                            </div>
                            <p className="mt-2 w-full truncate text-xs font-semibold text-zinc-100">
                              {ar.name}
                            </p>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  {(searchFilter === 'all' || searchFilter === 'album') && searchResults.albums.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-zinc-200">Albums</h3>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {searchResults.albums.map((al) => (
                          <button
                            key={al.id}
                            type="button"
                            onClick={() => void openAlbum(al.id)}
                            className="rounded-xl border border-white/[0.07] bg-[#111116] p-2.5 text-left hover:border-white/20"
                          >
                            <div className="aspect-square overflow-hidden rounded-lg bg-[#18181f]">
                              {al.imageLarge || al.imageSmall ? (
                                <img
                                  src={al.imageLarge || al.imageSmall}
                                  alt={al.name}
                                  loading="lazy"
                                  decoding="async"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <Disc3 className="h-8 w-8 text-zinc-600" />
                              )}
                            </div>
                            <p className="mt-2 truncate text-xs font-semibold text-zinc-100">
                              {al.name}
                            </p>
                            <p className="truncate text-[11px] text-zinc-500">
                              {formatArtists(al.artists)}
                            </p>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}

                  {(searchFilter === 'all' || searchFilter === 'playlist') && searchResults.playlists.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-zinc-200">Playlists</h3>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {searchResults.playlists.map((pl) => (
                          <div
                            key={pl.id}
                            className="rounded-xl border border-white/[0.07] bg-[#111116] p-2.5"
                          >
                            <button
                              type="button"
                              onClick={() => void openPlaylist(pl)}
                              className="aspect-square w-full overflow-hidden rounded-lg bg-[#18181f]"
                            >
                              {pl.imageLarge || pl.imageSmall ? (
                                <img
                                  src={pl.imageLarge || pl.imageSmall}
                                  alt={pl.name}
                                  loading="lazy"
                                  decoding="async"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <ListMusic className="h-8 w-8 text-zinc-600" />
                              )}
                            </button>
                            <div className="mt-2 flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => void openPlaylist(pl)}
                                className="min-w-0 flex-1 text-left"
                              >
                                <p className="truncate text-xs font-semibold text-zinc-100">
                                  {pl.name}
                                </p>
                                <p className="truncate text-[10px] text-zinc-500">
                                  {pl.ownerName}
                                </p>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handlePlayBody({ contextUri: pl.uri })}
                                aria-label={`Play ${pl.name}`}
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#1DB954] text-black"
                              >
                                <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {!searching &&
                    searchResults.tracks.length === 0 &&
                    searchResults.albums.length === 0 &&
                    searchResults.artists.length === 0 &&
                    searchResults.playlists.length === 0 && (
                      <div className="rounded-xl border border-dashed border-white/[0.1] px-4 py-10 text-center text-sm text-zinc-500">
                        No matches for &ldquo;{searchQuery}&rdquo;.
                      </div>
                    )}
                </div>
              )}
            </div>
          )}

          {/* LIKED SONGS */}
          {view === 'liked' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-semibold text-zinc-50">Liked Songs</h2>
                  <p className="text-xs text-zinc-500">{likedTotal || likedTracks.length} saved tracks</p>
                </div>
                {likedTracks.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handlePlayTrackFromList(likedTracks.map((x) => x.track), 0)}
                    className="inline-flex h-10 items-center gap-2 rounded-full bg-[#1DB954] px-4 text-xs font-semibold text-black hover:bg-[#22c95d]"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" /> Play All
                  </button>
                )}
              </div>
              {loadingDetail && likedTracks.length === 0 ? (
                <div className="flex h-40 items-center justify-center text-xs text-zinc-500">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading Liked Songs...
                </div>
              ) : (
                <>
                  <TrackList
                    items={likedListItems}
                    currentTrackUri={currentTrackUri}
                    isPlaying={isPlaying}
                    likedMap={likedMap}
                    emptyText="No liked songs yet."
                    onPlay={(_track, idx) =>
                      handlePlayTrackFromList(likedTracks.map((x) => x.track), idx)
                    }
                    onToggleLike={handleToggleLike}
                    onAddToQueue={handleAddToQueue}
                    onAddToPlaylist={(t) => setAddToPlaylistTrack(t)}
                    onOpenAlbum={(id) => void openAlbum(id)}
                    onOpenArtist={(id) => void openArtist(id)}
                  />
                  {likedHasMore && (
                    <div className="pt-2 text-center">
                      <button
                        type="button"
                        disabled={loadingDetail}
                        onClick={() => void loadLikedTracks(likedTracks.length)}
                        className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/[0.1] bg-[#121217] px-5 text-xs text-zinc-200 hover:border-white/25"
                      >
                        Load more
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* RECENTLY PLAYED */}
          {view === 'recent' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-zinc-50">Recently Played</h2>
                <button
                  type="button"
                  onClick={() => void loadRecent()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/[0.1] bg-[#121217] px-3 text-xs text-zinc-200 hover:border-white/25"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingDetail ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>
              <TrackList
                items={recentListItems}
                currentTrackUri={currentTrackUri}
                isPlaying={isPlaying}
                likedMap={likedMap}
                emptyText="No recently played tracks found."
                onPlay={(_track, idx) =>
                  handlePlayTrackFromList(recentTracks.map((x) => x.track), idx)
                }
                onToggleLike={handleToggleLike}
                onAddToQueue={handleAddToQueue}
                onAddToPlaylist={(t) => setAddToPlaylistTrack(t)}
                onOpenAlbum={(id) => void openAlbum(id)}
                onOpenArtist={(id) => void openArtist(id)}
              />
            </div>
          )}

          {/* QUEUE */}
          {view === 'queue' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-zinc-50">Playback Queue</h2>
                <button
                  type="button"
                  onClick={() => void loadQueue()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/[0.1] bg-[#121217] px-3 text-xs text-zinc-200 hover:border-white/25"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingDetail ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>
              {queueCurrent && (
                <div className="rounded-xl border border-[#1DB954]/30 bg-[#1DB954]/[0.07] p-3">
                  <p className="mb-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#1DB954]">
                    Now Playing
                  </p>
                  <div className="flex items-center gap-3">
                    {queueCurrent.album?.imageSmall && (
                      <img
                        src={queueCurrent.album.imageSmall}
                        alt=""
                        className="h-11 w-11 rounded-lg object-cover"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-zinc-100">{queueCurrent.name}</p>
                      <p className="truncate text-xs text-zinc-400">
                        {formatArtists(queueCurrent.artists)}
                      </p>
                    </div>
                    <span className="font-mono text-xs text-zinc-400">
                      {formatDuration(queueCurrent.durationMs)}
                    </span>
                  </div>
                </div>
              )}
              <div className="space-y-2">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Up Next ({queueItems.length})
                </p>
                <TrackList
                  items={queueListItems}
                  currentTrackUri={currentTrackUri}
                  isPlaying={isPlaying}
                  likedMap={likedMap}
                  emptyText="Queue is empty. Tap + on any song to queue it next."
                  onPlay={(_track, idx) => handlePlayTrackFromList(queueItems, idx)}
                  onToggleLike={handleToggleLike}
                  onAddToQueue={handleAddToQueue}
                  onAddToPlaylist={(t) => setAddToPlaylistTrack(t)}
                  onOpenAlbum={(id) => void openAlbum(id)}
                  onOpenArtist={(id) => void openArtist(id)}
                />
              </div>
            </div>
          )}

          {/* DEVICES (ALEXA / LAPTOP / PHONE) */}
          {view === 'devices' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-semibold text-zinc-50">Connect a Device</h2>
                  <p className="text-xs text-zinc-500">
                    Tap any device to instantly transfer playback there.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void refreshDevices()}
                  disabled={loadingDevices}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/[0.1] bg-[#121217] px-3.5 text-xs font-medium text-zinc-200 hover:border-white/25"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingDevices ? 'animate-spin' : ''}`} />
                  Scan Devices
                </button>
              </div>

              {devices.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/[0.12] bg-[#0f0f13] p-6 text-center">
                  <Speaker className="mx-auto mb-2 h-9 w-9 text-zinc-600" />
                  <p className="text-sm font-medium text-zinc-200">No active devices found</p>
                  <p className="mt-1 text-xs text-zinc-500">
                    Wake your speaker or app, then tap Scan Devices.
                  </p>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {devices.map((dev) => {
                    const active = dev.isActive;
                    const kind = getDeviceKind(dev);
                    return (
                      <div
                        key={dev.id}
                        className={`flex items-center justify-between gap-3 rounded-2xl border p-4 transition-colors ${
                          active
                            ? 'border-[#1DB954]/45 bg-[#1DB954]/[0.08]'
                            : 'border-white/[0.08] bg-[#111116]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${
                              active ? 'bg-[#1DB954]/20 text-[#1DB954]' : 'bg-white/[0.06] text-zinc-300'
                            }`}
                          >
                            <DeviceIcon device={dev} className="h-6 w-6" />
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-zinc-100">
                              {dev.name}
                            </p>
                            <p className="font-mono text-[11px] text-zinc-400">
                              {getDeviceLabel(dev)}
                              {active ? ' · Active' : ''}
                              {typeof dev.volumePercent === 'number'
                                ? ` · ${dev.volumePercent}%`
                                : ''}
                              {kind === 'alexa' ? ' · Echo' : ''}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={dev.isRestricted || busyAction === `device:${dev.id}`}
                          onClick={() => void handleTransferDevice(dev.id, true)}
                          className={`inline-flex h-10 shrink-0 items-center gap-1 rounded-xl px-3.5 text-xs font-semibold active:scale-95 disabled:opacity-40 ${
                            active
                              ? 'border border-[#1DB954]/40 bg-[#1DB954]/15 text-[#1DB954]'
                              : 'bg-zinc-100 text-zinc-950 hover:bg-white'
                          }`}
                        >
                          {active ? 'Playing Here' : 'Play Here'}
                          {!active && <ChevronRight className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="rounded-xl border border-white/[0.07] bg-[#0f0f13] p-4 text-xs leading-relaxed text-zinc-400">
                <p className="font-semibold text-zinc-200">Quick tips for Alexa, Laptop &amp; Phone</p>
                <ul className="mt-2 space-y-1.5 list-disc pl-4">
                  <li>
                    <strong className="text-zinc-200">Alexa / Echo:</strong> Link Spotify in the Alexa app once. If your Echo isn&apos;t listed here, say <em>&ldquo;Alexa, Spotify Connect&rdquo;</em> or <em>&ldquo;Alexa, connect to Spotify&rdquo;</em>, then tap Scan Devices.
                  </li>
                  <li>
                    <strong className="text-zinc-200">Laptop / Phone:</strong> Keep the Spotify app open once on that device so Spotify Connect exposes it to this controller.
                  </li>
                  <li>
                    <strong className="text-zinc-200">Volume:</strong> Echo and laptop devices support remote volume slider + mute directly from this tablet deck.
                  </li>
                </ul>
              </div>
            </div>
          )}
        </main>

        {/* RIGHT DECK: Persistent Now Playing Console (17" tablet landscape / desktop) */}
        <div className={`hidden xl:block ${tabletMode ? 'min-h-0 overflow-y-auto' : ''}`}>
          <PlayerDeck
            playback={playback}
            isLiked={isCurrentLiked}
            devices={devices}
            selectedDeviceId={selectedDeviceId}
            loadingDevices={loadingDevices}
            busyAction={busyAction}
            onTogglePlay={() => void handleTogglePlay()}
            onNext={() => void handleNext()}
            onPrevious={() => void handlePrevious()}
            onSeek={(ms) => void handleSeek(ms)}
            onVolume={(vol) => void handleVolume(vol)}
            onToggleShuffle={() => void handleToggleShuffle()}
            onCycleRepeat={() => void handleCycleRepeat()}
            onToggleLike={handleToggleLike}
            onAddToPlaylist={(t) => setAddToPlaylistTrack(t)}
            onTransferDevice={(id, play) => void handleTransferDevice(id, play)}
            onRefreshDevices={() => void refreshDevices()}
            onOpenQueue={() => navigateView('queue')}
            onOpenDevices={() => navigateView('devices')}
            onOpenAlbum={(id) => void openAlbum(id)}
            onOpenArtist={(id) => void openArtist(id)}
          />
        </div>
      </div>

      {/* MOBILE / PORTRAIT TABLET MINI PLAYER BAR */}
      <div className="fixed inset-x-2 bottom-[calc(4.35rem+env(safe-area-inset-bottom))] z-30 flex items-center gap-3 rounded-2xl border border-white/[0.12] bg-[#0e0e13] px-3 py-2 shadow-xl lg:bottom-3 xl:hidden">
        <button
          type="button"
          onClick={() => setMobileDeckOpen(true)}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#18181f]">
            {playback?.item?.album?.imageSmall ? (
              <img
                src={playback.item.album.imageSmall}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : (
              <Music2 className="h-5 w-5 text-zinc-500" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-zinc-100">
              {playback?.item?.name || playback?.episodeTitle || 'Tap to open player'}
            </p>
            <p className="truncate text-[11px] text-zinc-400">
              {playback?.device ? `${playback.device.name} · ` : ''}
              {playback?.item
                ? formatArtists(playback.item.artists)
                : 'Spotify Connect'}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => void handleTogglePlay()}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#1DB954] text-black active:scale-95"
        >
          {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
        </button>
        <button
          type="button"
          onClick={() => void handleNext()}
          aria-label="Next track"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/[0.1] bg-[#16161d] text-zinc-100 active:scale-95"
        >
          <SkipForward className="h-4 w-4 fill-current" />
        </button>
      </div>

      {/* EXPANDABLE MOBILE / PORTRAIT NOW PLAYING SHEET */}
      {mobileDeckOpen && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-[#050506] p-3 xl:hidden">
          <div className="mx-auto max-w-lg">
            <PlayerDeck
              playback={playback}
              isLiked={isCurrentLiked}
              devices={devices}
              selectedDeviceId={selectedDeviceId}
              loadingDevices={loadingDevices}
              busyAction={busyAction}
              onTogglePlay={() => void handleTogglePlay()}
              onNext={() => void handleNext()}
              onPrevious={() => void handlePrevious()}
              onSeek={(ms) => void handleSeek(ms)}
              onVolume={(vol) => void handleVolume(vol)}
              onToggleShuffle={() => void handleToggleShuffle()}
              onCycleRepeat={() => void handleCycleRepeat()}
              onToggleLike={handleToggleLike}
              onAddToPlaylist={(t) => {
                setMobileDeckOpen(false);
                setAddToPlaylistTrack(t);
              }}
              onTransferDevice={(id, play) => void handleTransferDevice(id, play)}
              onRefreshDevices={() => void refreshDevices()}
              onOpenQueue={() => {
                setMobileDeckOpen(false);
                navigateView('queue');
              }}
              onOpenDevices={() => {
                setMobileDeckOpen(false);
                navigateView('devices');
              }}
              onOpenAlbum={(id) => {
                setMobileDeckOpen(false);
                void openAlbum(id);
              }}
              onOpenArtist={(id) => {
                setMobileDeckOpen(false);
                void openArtist(id);
              }}
              compactHeader={
                <div className="flex items-center justify-between border-b border-white/[0.07] pb-2">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                    Now Playing
                  </span>
                  <button
                    type="button"
                    onClick={() => setMobileDeckOpen(false)}
                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                    aria-label="Close Now Playing"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              }
            />
          </div>
        </div>
      )}

      {/* Toast notification */}
      {toast && (
        <div className="pointer-events-none fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full border border-[#1DB954]/35 bg-[#0e1510] px-4 py-2 text-xs font-medium text-[#d8f8e3] shadow-lg xl:bottom-6">
          {toast}
        </div>
      )}

      {/* Create Playlist Modal */}
      <Modal
        open={createPlaylistOpen}
        onClose={() => setCreatePlaylistOpen(false)}
        title="Create Spotify Playlist"
        subtitle="Creates a new playlist directly in your Spotify account."
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="sp-pl-name" className="mb-1 block text-xs text-zinc-400">
              Playlist Name
            </label>
            <input
              id="sp-pl-name"
              type="text"
              value={newPlaylistName}
              onChange={(e) => setNewPlaylistName(e.target.value)}
              placeholder="e.g. Late Night Study"
              className="h-11 w-full rounded-xl border border-white/[0.1] bg-[#121217] px-3 text-sm text-zinc-100 outline-none focus:border-[#1DB954]/60"
            />
          </div>
          <div>
            <label htmlFor="sp-pl-desc" className="mb-1 block text-xs text-zinc-400">
              Description (optional)
            </label>
            <input
              id="sp-pl-desc"
              type="text"
              value={newPlaylistDesc}
              onChange={(e) => setNewPlaylistDesc(e.target.value)}
              placeholder="Focus beats for coding..."
              className="h-11 w-full rounded-xl border border-white/[0.1] bg-[#121217] px-3 text-sm text-zinc-100 outline-none focus:border-[#1DB954]/60"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-zinc-300">
            <input
              type="checkbox"
              checked={newPlaylistPublic}
              onChange={(e) => setNewPlaylistPublic(e.target.checked)}
              className="h-4 w-4 accent-[#1DB954]"
            />
            Make playlist public
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreatePlaylistOpen(false)}
              className="h-10 rounded-xl border border-white/[0.1] px-4 text-xs text-zinc-300 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!newPlaylistName.trim() || creatingPlaylist}
              onClick={() => void handleCreatePlaylist()}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#1DB954] px-5 text-xs font-semibold text-black hover:bg-[#22c95d] disabled:opacity-50"
            >
              {creatingPlaylist && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create
            </button>
          </div>
        </div>
      </Modal>

      {/* Add to Playlist Modal */}
      <Modal
        open={Boolean(addToPlaylistTrack)}
        onClose={() => setAddToPlaylistTrack(null)}
        title="Add to Playlist"
        subtitle={
          addToPlaylistTrack
            ? `${addToPlaylistTrack.name} · ${formatArtists(addToPlaylistTrack.artists)}`
            : ''
        }
      >
        <div className="max-h-[55vh] space-y-1.5 overflow-y-auto">
          {ownedPlaylists.length === 0 ? (
            <p className="py-6 text-center text-xs text-zinc-500">
              No editable playlists yet. Create one first!
            </p>
          ) : (
            ownedPlaylists.map((pl) => (
              <button
                key={pl.id}
                type="button"
                disabled={addingToPlaylistId === pl.id}
                onClick={() => void handleAddTrackToPlaylist(pl)}
                className="flex min-h-[52px] w-full items-center gap-3 rounded-xl border border-white/[0.07] bg-[#111116] px-3 py-2 text-left hover:border-[#1DB954]/40 hover:bg-[#1DB954]/[0.06]"
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#18181f]">
                  {pl.imageSmall ? (
                    <img src={pl.imageSmall} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <ListMusic className="h-4 w-4 text-zinc-500" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-zinc-100">{pl.name}</p>
                  <p className="text-[11px] text-zinc-500">{pl.totalTracks} tracks</p>
                </div>
                {addingToPlaylistId === pl.id ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#1DB954]" />
                ) : (
                  <Plus className="h-4 w-4 text-zinc-400" />
                )}
              </button>
            ))
          )}
        </div>
      </Modal>

      {/* Disconnect Confirmation Modal */}
      <Modal
        open={disconnectOpen}
        onClose={() => setDisconnectOpen(false)}
        title="Disconnect Spotify?"
        subtitle="Removes your saved Spotify tokens from DayOS. Your Spotify account and playlists are untouched."
      >
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setDisconnectOpen(false)}
            className="h-10 rounded-xl border border-white/[0.1] px-4 text-xs text-zinc-300 hover:bg-white/[0.05]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleDisconnect()}
            className="h-10 rounded-xl bg-rose-500 px-4 text-xs font-semibold text-white hover:bg-rose-400"
          >
            Disconnect
          </button>
        </div>
      </Modal>
    </div>
  );
}
