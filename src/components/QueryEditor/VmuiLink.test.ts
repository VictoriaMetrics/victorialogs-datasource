import { dateTimeForTimeZone, PanelData } from '@grafana/data';

import { getTimeUrlParams } from './VmuiLink';

const TOKYO_OFFSET_MIN = 540;

describe('getTimeUrlParams', () => {
  it('gives the end of the range in UTC and keeps the time zone of the range', () => {
    const from = dateTimeForTimeZone('Asia/Tokyo', 1600000000000);
    const to = dateTimeForTimeZone('Asia/Tokyo', 1600000060000);
    const panelData = { timeRange: { from, to, raw: { from: 'now-1m', to: 'now' } } } as unknown as PanelData;

    const params = getTimeUrlParams(panelData);

    expect(params['g0.end_input']).toBe('2020-09-13 12:27');
    expect(to.utcOffset()).toBe(TOKYO_OFFSET_MIN);
  });
});
