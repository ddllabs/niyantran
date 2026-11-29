// The channel bar's place while the channels load: the REAL bar, drawn with stand-in lists and channels, so it takes
// exactly the size the bar will at every width (the tabs row, the chip strip, the Channels button row on narrow
// windows). It is hidden from assistive technology, inert (nothing in it takes focus or a click) and its text and
// chips are blanked by CSS (.ltv-barskel in liveTv.css).
import { ChannelBar } from './ChannelBar.jsx';

const LISTS = [
  { id: 'top-hi', name: 'Hindi', short: 'Hindi', kind: 'top' },
  { id: 'top-en', name: 'English', short: 'English', kind: 'top' },
];
const CHANNELS = Array.from({ length: 8 }, (_, i) => ({
  id: `skeleton-${i}`, name: 'Channel name', short: 'CH', lang: 'Hindi', lists: ['top-hi'], status: 'recent', category: 'NEWS',
}));
const NOTHING = () => {};

export function ChannelBarSkeleton() {
  return (
    <div className="ltv-barskel" aria-hidden="true" inert>
      <ChannelBar channels={CHANNELS} lists={LISTS} activeChannelId="" playbackMode="archive" loading={false} following={[]} onSelectChannel={NOTHING} />
    </div>
  );
}
