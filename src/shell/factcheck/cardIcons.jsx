// 2026-12-03 (F549): the small line icons of a claim card's tools (See in transcript, Copy, Check again) and of the
// ended bar's Close. 20px, drawn in currentColor; always aria-hidden: each button carries its own accessible name.
const base = {
  width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2,
  strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
};

export function TranscriptIcon() {
  return <svg {...base}><path d="M4 6h16M4 10h16M4 14h10M4 18h7" /></svg>;
}

export function CopyIcon() {
  return <svg {...base}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h8" /></svg>;
}

export function DoneIcon() {
  return <svg {...base}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
}

export function RecheckIcon() {
  return <svg {...base}><path d="M20 12a8 8 0 1 1-2.34-5.66" /><path d="M20 4v5h-5" /></svg>;
}

export function CloseIcon() {
  return <svg {...base}><path d="M6 6l12 12M18 6L6 18" /></svg>;
}
