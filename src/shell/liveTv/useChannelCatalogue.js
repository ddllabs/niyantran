import { useEffect, useState } from 'react';
import { fetchLiveTvChannels } from '../../lib/liveTvClient.js';

// The channel catalogue of the Live TV page (moved out of LiveTvPage.jsx unchanged): the list as last read, the
// client's lists and categories, when it was read, and the read itself. `setActiveChannelId` is the page's: the
// channel shown is the first of the list when the chosen one is not in it.
export function useChannelCatalogue(open, setActiveChannelId) {
  const [channels, setChannels] = useState([]);
  const [channelsLoading, setChannelsLoading] = useState(true);
  const [listReadAt, setListReadAt] = useState(0); // when the channel list was last read (ms); 0 = not yet
  const [channelsNonce, setChannelsNonce] = useState(0); // a pick after the list turned old reads it again
  const [lists, setLists] = useState([]); // the client's ten lists, from the server; none means the older category card
  const [categories, setCategories] = useState(['ALL', 'NEWS', 'EDUCATION', 'POLITICS', 'ECONOMICS', 'RESEARCH', 'GENERAL']);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetchLiveTvChannels().then((data) => {
      if (cancelled) return;
      setChannelsLoading(false);
      if (data.ok && Array.isArray(data.channels) && data.channels.length) {
        setChannels(data.channels);
        setLists(Array.isArray(data.lists) ? data.lists : []);
        setListReadAt(Date.now());
        if (Array.isArray(data.categories) && data.categories.length) {
          setCategories(['ALL', ...data.categories.filter((c) => c !== 'ALL')]);
        }
        // the channel shown is the one the page works on: when the chosen one (perhaps remembered, or named in the
        // address) is not in the list, DD News, else the first of the list
        const has = (id) => data.channels.some((c) => c.id === id);
        setActiveChannelId((cur) => (has(cur) ? cur : has('dd-news') ? 'dd-news' : data.channels[0].id));
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, channelsNonce]);
  return { channels, channelsLoading, lists, listReadAt, categories, setChannelsNonce };
}
