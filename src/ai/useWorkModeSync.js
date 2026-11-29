import { useEffect, useRef } from 'react';

/**
 * F430: keeps the phone header's Chat | Work switch and the panel's Work mode button in step. Work mode is the
 * evidence viewer: the shell's `aiMode` of 'work' opens it and 'chat' closes it, and a viewer opened or closed from
 * the panel is reported back through `onAiModeChange`. Each side acts only on a change, so neither undoes the other.
 */
export default function useWorkModeSync({ aiMode, viewerOpen, openViewer, closeViewer, onAiModeChange }) {
  const appliedMode = useRef(aiMode);
  const reportedOpen = useRef(viewerOpen);

  useEffect(() => {
    if (appliedMode.current === aiMode) return;
    appliedMode.current = aiMode;
    if (aiMode === 'work' && !viewerOpen) openViewer();
    else if (aiMode === 'chat' && viewerOpen) closeViewer();
  }, [aiMode, viewerOpen, openViewer, closeViewer]);

  useEffect(() => {
    if (reportedOpen.current === viewerOpen) return;
    reportedOpen.current = viewerOpen;
    appliedMode.current = viewerOpen ? 'work' : 'chat';
    onAiModeChange?.(appliedMode.current);
  }, [viewerOpen, onAiModeChange]);
}
