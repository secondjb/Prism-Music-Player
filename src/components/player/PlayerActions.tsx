import React, { useEffect, useState } from 'react';
import { ListMusic, Timer, Speaker, Mic2 } from 'lucide-react';
import { IconButton, Badge, Tooltip } from '../ui';
import { usePlayerStore } from '../../store/usePlayerStore';
import { SleepTimerModal } from '../SleepTimerModal';
import { AudioDeviceModal } from '../AudioDeviceModal';
import { cn } from '../../utils/cn';

export const PlayerActions: React.FC = () => {
  const isQueueOpen = usePlayerStore((s) => s.isQueueOpen);
  const queueLength = usePlayerStore((s) => s.queue.length);
  const sleepTimerActive = usePlayerStore((s) => s.sleepTimer.active);
  const showLyricsFullscreen = usePlayerStore((s) => s.showLyricsFullscreen);
  const setShowLyricsFullscreen = usePlayerStore((s) => s.setShowLyricsFullscreen);

  const [isTimerModalOpen, setIsTimerModalOpen] = useState(false);
  const [isDeviceModalOpen, setIsDeviceModalOpen] = useState(false);

  // Close popovers whenever the Queue modal opens externally
  useEffect(() => {
    if (isQueueOpen) {
      setIsTimerModalOpen(false);
      setIsDeviceModalOpen(false);
    }
  }, [isQueueOpen]);

  const handleToggleQueue = () => {
    setIsTimerModalOpen(false);
    setIsDeviceModalOpen(false);
    usePlayerStore.setState((s) => ({ isQueueOpen: !s.isQueueOpen }));
  };

  const handleToggleTimer = () => {
    usePlayerStore.setState({ isQueueOpen: false });
    setIsDeviceModalOpen(false);
    setIsTimerModalOpen((prev) => !prev);
  };

  const handleToggleDevice = () => {
    usePlayerStore.setState({ isQueueOpen: false });
    setIsTimerModalOpen(false);
    setIsDeviceModalOpen((prev) => !prev);
  };

  return (
    <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
      {/* Play Queue Drawer Button */}
      <Tooltip title="Play Queue">
        <IconButton
          size="sm"
          variant="ghost"
          aria-label="Play Queue"
          onClick={handleToggleQueue}
          className={cn(
            'p-2 mr-1 rounded-xl hover:text-white hover:bg-white/8',
            isQueueOpen ? 'text-white bg-white/10' : 'text-zinc-400 bg-transparent',
          )}
        >
          <Badge
            count={queueLength > 0 ? queueLength : 0}
            invisible={queueLength === 0}
          >
            <ListMusic size={20} />
          </Badge>
        </IconButton>
      </Tooltip>

      {/* Sleep Timer Button */}
      <div className="relative hidden md:inline-flex">
        <Tooltip title="Sleep Timer">
          <IconButton
            size="sm"
            variant="ghost"
            aria-label="Sleep Timer"
            onClick={handleToggleTimer}
            className={cn(
              'relative p-2 rounded-xl bg-transparent border-0 hover:text-white hover:bg-white/8',
              sleepTimerActive ? 'text-accent' : 'text-zinc-400',
            )}
          >
            <Timer size={20} />
            {sleepTimerActive && (
              <span
                className="absolute top-0.5 right-0.5 w-2 h-2 rounded-full"
                style={{
                  backgroundColor: 'var(--color-stop-1, #6366f1)',
                  boxShadow: '0 0 6px var(--color-stop-1, #6366f1)',
                }}
              />
            )}
          </IconButton>
        </Tooltip>
        <SleepTimerModal isOpen={isTimerModalOpen} onClose={() => setIsTimerModalOpen(false)} />
      </div>

      {/* Audio Output Devices Button */}
      <div className="relative hidden md:inline-flex">
        <Tooltip title="Audio Output & Quality">
          <IconButton
            data-audio-speaker-btn="true"
            size="sm"
            variant="ghost"
            aria-label="Audio Output & Quality"
            onClick={handleToggleDevice}
            className={cn(
              'p-2 rounded-xl hover:text-white',
              isDeviceModalOpen
                ? 'text-white bg-accent shadow-[0_0_14px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_40%,transparent)] hover:bg-accent'
                : 'text-zinc-400 bg-transparent hover:bg-white/8',
            )}
          >
            <Speaker size={20} />
          </IconButton>
        </Tooltip>
        <AudioDeviceModal isOpen={isDeviceModalOpen} onClose={() => setIsDeviceModalOpen(false)} />
      </div>

      {/* Fullscreen Lyrics / Karaoke Toggle Button */}
      <Tooltip title="Karaoke / Fullscreen Lyrics">
        <IconButton
          size="sm"
          variant="ghost"
          aria-label="Karaoke / Fullscreen Lyrics"
          onClick={() => setShowLyricsFullscreen(!showLyricsFullscreen)}
          className={cn(
            'p-2 rounded-xl hover:text-white',
            showLyricsFullscreen
              ? 'text-white bg-accent shadow-[0_0_14px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_40%,transparent)] hover:bg-accent'
              : 'text-zinc-400 bg-transparent hover:bg-white/8',
          )}
        >
          <Mic2 size={20} />
        </IconButton>
      </Tooltip>
    </div>
  );
};
