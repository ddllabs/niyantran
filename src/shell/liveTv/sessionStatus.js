export const SESSION_ACTIVE = new Set(['sharing', 'starting', 'running', 'ending']);
export const SESSION_OPEN = new Set([...SESSION_ACTIVE, 'choosing']); // the panel is busy with a session or a start screen
