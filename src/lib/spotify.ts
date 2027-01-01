export const SPOTIFY_API = '/api/integrations/spotify';

export interface SpotifyAccount {
  id: string;
  displayName: string;
  email: string;
  product: string;
  avatarUrl: string;
  connectedAt: string;
}

export interface SpotifyStatus {
  configured: boolean;
  connected: boolean;
  redirectUri: string;
  missingConfig: string[];
  account: SpotifyAccount | null;
}

export interface SpotifyArtistRef {
  id: string;
  name: string;
  uri: string;
}

export interface SpotifyAlbumRef {
  id: string;
  name: string;
  uri: string;
  releaseDate: string;
  imageSmall: string;
  imageLarge: string;
}

export interface SpotifyTrack {
  id: string;
  uri: string;
  name: string;
  type: string;
  durationMs: number;
  explicit: boolean;
  trackNumber: number;
  artists: SpotifyArtistRef[];
  album: SpotifyAlbumRef;
  externalUrl: string;
  isPlayable: boolean;
}

export interface SpotifyPlaylist {
  id: string;
  uri: string;
  name: string;
  description: string;
  imageSmall: string;
  imageLarge: string;
  ownerId: string;
  ownerName: string;
  totalTracks: number;
  isPublic: boolean;
  collaborative: boolean;
  snapshotId: string;
  externalUrl: string;
}

export interface SpotifyAlbum {
  id: string;
  uri: string;
  name: string;
  albumType: string;
  releaseDate: string;
  totalTracks: number;
  artists: SpotifyArtistRef[];
  imageSmall: string;
  imageLarge: string;
  externalUrl: string;
}

export interface SpotifyArtist {
  id: string;
  uri: string;
  name: string;
  genres: string[];
  imageSmall: string;
  imageLarge: string;
  externalUrl: string;
}

export interface SpotifyDevice {
  id: string;
  name: string;
  type: string;
  isActive: boolean;
  isPrivateSession: boolean;
  isRestricted: boolean;
  volumePercent: number | null;
  supportsVolume: boolean;
}

export interface SpotifyPlaybackState {
  isPlaying: boolean;
  progressMs: number;
  timestamp: number;
  shuffleState: boolean;
  repeatState: 'off' | 'track' | 'context';
  device: SpotifyDevice | null;
  context: {
    type: string;
    uri: string;
  } | null;
  item: SpotifyTrack | null;
  episodeTitle: string | null;
  episodeShow: string | null;
  episodeDurationMs: number;
  episodeImage: string;
}

export interface SpotifySearchResults {
  tracks: SpotifyTrack[];
  albums: SpotifyAlbum[];
  artists: SpotifyArtist[];
  playlists: SpotifyPlaylist[];
  hasMore: {
    track?: boolean;
    album?: boolean;
    artist?: boolean;
    playlist?: boolean;
  };
  offset: number;
  limit: number;
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatArtists(artists: SpotifyArtistRef[] | undefined): string {
  if (!Array.isArray(artists) || artists.length === 0) return 'Unknown Artist';
  return artists.map((a) => a.name).filter(Boolean).join(', ');
}

export function getDeviceKind(
  device: Pick<SpotifyDevice, 'type' | 'name'>
): 'alexa' | 'speaker' | 'computer' | 'phone' | 'tablet' | 'tv' | 'other' {
  const type = String(device.type || '').toLowerCase();
  const name = String(device.name || '').toLowerCase();
  if (/\b(echo|alexa|dot|show|studio|pop|flex)\b/.test(name)) return 'alexa';
  if (type === 'speaker' || type === 'avr' || type === 'stb' || type === 'audiodongle') {
    return 'speaker';
  }
  if (type === 'computer') return 'computer';
  if (type === 'smartphone') return 'phone';
  if (type === 'tablet') return 'tablet';
  if (type === 'tv' || type === 'castvideo' || type === 'gameconsole') return 'tv';
  return 'other';
}

export function getDeviceLabel(device: Pick<SpotifyDevice, 'type' | 'name'>): string {
  const kind = getDeviceKind(device);
  if (kind === 'alexa') return 'Alexa';
  if (kind === 'computer') return 'Laptop / PC';
  if (kind === 'phone') return 'Phone';
  if (kind === 'tablet') return 'Tablet';
  if (kind === 'speaker') return 'Speaker';
  if (kind === 'tv') return 'TV / Cast';
  return device.type || 'Device';
}

export function formatRelativePlayedAt(iso: string): string {
  if (!iso) return '';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return '';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}
