import React from 'react';
import {
  Heart,
  ListPlus,
  Music2,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  formatArtists,
  formatDuration,
  formatRelativePlayedAt,
  type SpotifyTrack,
} from '../../lib/spotify';

interface TrackRowProps {
  track: SpotifyTrack;
  index: number;
  isCurrent: boolean;
  isPlaying: boolean;
  isLiked: boolean;
  sublabel?: string;
  playedAt?: string;
  showRemove?: boolean;
  onPlay: (track: SpotifyTrack, index: number) => void;
  onToggleLike: (track: SpotifyTrack, nextSaved: boolean) => void;
  onAddToQueue: (track: SpotifyTrack) => void;
  onAddToPlaylist: (track: SpotifyTrack) => void;
  onRemove?: (track: SpotifyTrack) => void;
  onOpenAlbum?: (albumId: string) => void;
  onOpenArtist?: (artistId: string) => void;
}

const TrackRow = React.memo(function TrackRow({
  track,
  index,
  isCurrent,
  isPlaying,
  isLiked,
  sublabel,
  playedAt,
  showRemove,
  onPlay,
  onToggleLike,
  onAddToQueue,
  onAddToPlaylist,
  onRemove,
  onOpenAlbum,
  onOpenArtist,
}: TrackRowProps) {
  const thumb = track.album?.imageSmall;
  const primaryArtist = track.artists?.[0];

  return (
    <div
      className={`group flex min-h-[60px] items-center gap-3 rounded-xl border px-2.5 py-2 transition-colors sm:px-3 ${
        isCurrent
          ? 'border-[#1DB954]/40 bg-[#1DB954]/[0.08]'
          : 'border-transparent hover:border-white/[0.08] hover:bg-white/[0.04]'
      }`}
    >
      {/* Play / index */}
      <button
        type="button"
        onClick={() => onPlay(track, index)}
        disabled={!track.isPlayable}
        className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#16161c] active:scale-95 disabled:opacity-40"
        aria-label={`Play ${track.name}`}
      >
        {thumb ? (
          <img
            src={thumb}
            alt=""
            width={44}
            height={44}
            loading="lazy"
            decoding="async"
            className={`h-full w-full object-cover ${isCurrent ? 'opacity-45' : ''}`}
          />
        ) : (
          <Music2 className="h-4 w-4 text-zinc-500" />
        )}
        <span
          className={`absolute inset-0 flex items-center justify-center bg-black/45 transition-opacity ${
            isCurrent ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          {isCurrent && isPlaying ? (
            <span className="flex items-end gap-[2px]">
              <span className="h-3 w-[3px] rounded-sm bg-[#1DB954]" />
              <span className="h-4 w-[3px] rounded-sm bg-[#1DB954]" />
              <span className="h-2.5 w-[3px] rounded-sm bg-[#1DB954]" />
            </span>
          ) : (
            <Play className="h-4 w-4 fill-white text-white" />
          )}
        </span>
      </button>

      {/* Main metadata (tap to play) */}
      <button
        type="button"
        onClick={() => onPlay(track, index)}
        disabled={!track.isPlayable}
        className="min-w-0 flex-1 text-left"
      >
        <div className="flex items-center gap-1.5">
          <span
            className={`truncate text-sm font-medium ${
              isCurrent ? 'text-[#1DB954]' : 'text-zinc-100'
            }`}
          >
            {track.name}
          </span>
          {track.explicit && (
            <span className="shrink-0 rounded bg-white/[0.12] px-1 py-[1px] font-mono text-[9px] font-semibold leading-none text-zinc-300">
              E
            </span>
          )}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-zinc-400">
          {primaryArtist?.id && onOpenArtist ? (
            <span
              role="link"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                onOpenArtist(primaryArtist.id);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  onOpenArtist(primaryArtist.id);
                }
              }}
              className="truncate hover:text-zinc-200 hover:underline"
            >
              {formatArtists(track.artists)}
            </span>
          ) : (
            <span className="truncate">{formatArtists(track.artists)}</span>
          )}
          {(sublabel || track.album?.name) && (
            <>
              <span className="hidden text-zinc-600 sm:inline">·</span>
              {track.album?.id && onOpenAlbum && !sublabel ? (
                <span
                  role="link"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenAlbum(track.album.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      onOpenAlbum(track.album.id);
                    }
                  }}
                  className="hidden truncate hover:text-zinc-200 hover:underline sm:inline"
                >
                  {track.album.name}
                </span>
              ) : (
                <span className="hidden truncate sm:inline">{sublabel || track.album.name}</span>
              )}
            </>
          )}
        </div>
      </button>

      {/* Played at / duration */}
      {playedAt && (
        <span className="hidden shrink-0 font-mono text-[11px] text-zinc-500 md:inline">
          {formatRelativePlayedAt(playedAt)}
        </span>
      )}

      {/* Touch-friendly actions */}
      <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
        <button
          type="button"
          onClick={() => onToggleLike(track, !isLiked)}
          title={isLiked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
          aria-label={isLiked ? `Unlike ${track.name}` : `Like ${track.name}`}
          className={`flex h-10 w-10 items-center justify-center rounded-lg transition-colors active:scale-95 ${
            isLiked
              ? 'text-[#1DB954] hover:bg-[#1DB954]/10'
              : 'text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200'
          }`}
        >
          <Heart className={`h-4 w-4 ${isLiked ? 'fill-[#1DB954]' : ''}`} />
        </button>

        <button
          type="button"
          onClick={() => onAddToQueue(track)}
          title="Add to queue"
          aria-label={`Add ${track.name} to queue`}
          className="flex h-10 w-10 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 active:scale-95"
        >
          <ListPlus className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => onAddToPlaylist(track)}
          title="Add to playlist"
          aria-label={`Add ${track.name} to playlist`}
          className="hidden h-10 w-10 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 active:scale-95 sm:flex"
        >
          <Plus className="h-4 w-4" />
        </button>

        {showRemove && onRemove && (
          <button
            type="button"
            onClick={() => onRemove(track)}
            title="Remove from playlist"
            aria-label={`Remove ${track.name} from playlist`}
            className="flex h-10 w-10 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-rose-500/15 hover:text-rose-300 active:scale-95"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}

        <span className="hidden w-11 text-right font-mono text-[11px] tabular-nums text-zinc-500 md:inline">
          {formatDuration(track.durationMs)}
        </span>
      </div>
    </div>
  );
});

export interface TrackListItem {
  key: string;
  track: SpotifyTrack;
  sublabel?: string;
  playedAt?: string;
}

interface TrackListProps {
  items: TrackListItem[];
  currentTrackUri?: string;
  isPlaying: boolean;
  likedMap: Record<string, boolean>;
  showRemove?: boolean;
  emptyText?: string;
  onPlay: (track: SpotifyTrack, index: number) => void;
  onToggleLike: (track: SpotifyTrack, nextSaved: boolean) => void;
  onAddToQueue: (track: SpotifyTrack) => void;
  onAddToPlaylist: (track: SpotifyTrack) => void;
  onRemove?: (track: SpotifyTrack) => void;
  onOpenAlbum?: (albumId: string) => void;
  onOpenArtist?: (artistId: string) => void;
}

export const TrackList = React.memo(function TrackList({
  items,
  currentTrackUri,
  isPlaying,
  likedMap,
  showRemove,
  emptyText = 'No tracks found.',
  onPlay,
  onToggleLike,
  onAddToQueue,
  onAddToPlaylist,
  onRemove,
  onOpenAlbum,
  onOpenArtist,
}: TrackListProps) {
  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#0a0a0d] px-4 py-10 text-center text-sm text-zinc-500">
        {emptyText}
      </div>
    );
  }

  return (
    <div className="space-y-0.5">
      {items.map((entry, idx) => (
        <TrackRow
          key={entry.key}
          track={entry.track}
          index={idx}
          isCurrent={Boolean(currentTrackUri && entry.track.uri === currentTrackUri)}
          isPlaying={isPlaying}
          isLiked={Boolean(likedMap[entry.track.uri])}
          sublabel={entry.sublabel}
          playedAt={entry.playedAt}
          showRemove={showRemove}
          onPlay={onPlay}
          onToggleLike={onToggleLike}
          onAddToQueue={onAddToQueue}
          onAddToPlaylist={onAddToPlaylist}
          onRemove={onRemove}
          onOpenAlbum={onOpenAlbum}
          onOpenArtist={onOpenArtist}
        />
      ))}
    </div>
  );
});
