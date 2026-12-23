import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import RailContent from './RailContent.jsx';
import { BILL_FEATURE } from '../lib/nationalLandingSummary.js';

it('shows a first-screen bill action on phones and tablets while the record brief loads', () => {
  const bill = { id: 'bill-7', bill_name: 'Water Bill, 2026', bill_number: '7' };
  const feed = { feature: BILL_FEATURE, tier: 'national', rows: [bill] };
  const render = billActions => renderToStaticMarkup(<RailContent billActions={billActions} view="record" feed={feed} selected={bill} />);
  expect(render()).not.toContain('Ask AI about Water Bill, 2026');
  const html = render(true);
  expect(html).toContain('Ask AI about Water Bill, 2026');
  expect(html.indexOf('Ask AI about Water Bill, 2026')).toBeLessThan(html.indexOf('rp-record-loading'));
});
