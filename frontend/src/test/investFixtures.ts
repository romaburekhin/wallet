// Made-up invest-by-asset history shared by the unit tests (round numbers only).
import type { InvestHistory } from '@/lib/investAssets'

/** Four weeks. Shares: AAA (ticker) and Beta Corp (no ticker); a bond that is bought in week 3; a fund sold after week 2. */
export const FIXTURE: InvestHistory = {
  assets: [
    { key: 'instrument:1', name: 'Alpha Corp', ticker: 'AAA', asset_class: 'share' },
    { key: 'instrument:2', name: 'Beta Corp', ticker: null, asset_class: 'share' },
    { key: 'instrument:3', name: 'Government bond 2030', ticker: 'GOV30', asset_class: 'bond' },
    { key: 'position:9', name: 'Old fund', ticker: null, asset_class: 'fund' },
  ],
  weeks: [
    {
      snapshot_id: 1,
      date: '2026-10-05',
      assets: [
        { key: 'instrument:1', asset_class: 'share', value_base: '1000.0000' },
        { key: 'instrument:2', asset_class: 'share', value_base: '500.0000' },
        { key: 'position:9', asset_class: 'fund', value_base: '300.0000' },
      ],
    },
    {
      snapshot_id: 2,
      date: '2026-10-12',
      assets: [
        { key: 'instrument:1', asset_class: 'share', value_base: '1100.0000' },
        { key: 'instrument:2', asset_class: 'share', value_base: '500.0000' },
        { key: 'position:9', asset_class: 'fund', value_base: '300.0000' },
      ],
    },
    {
      snapshot_id: 3,
      date: '2026-10-19',
      assets: [
        { key: 'instrument:1', asset_class: 'share', value_base: '1100.0000' },
        { key: 'instrument:2', asset_class: 'share', value_base: '450.0000' },
        { key: 'instrument:3', asset_class: 'bond', value_base: '2000.0000' },
      ],
    },
    {
      snapshot_id: 4,
      date: '2026-10-26',
      assets: [
        { key: 'instrument:1', asset_class: 'share', value_base: '1210.0000' },
        { key: 'instrument:2', asset_class: 'share', value_base: '450.0000' },
        { key: 'instrument:3', asset_class: 'bond', value_base: '2100.0000' },
      ],
    },
  ],
}

/**
 * FIXTURE plus a fund that is reclassified: its rows were saved as shares in the first two weeks and as a fund from the
 * third on, while its current class is fund. The saved-class sums and the sums by current class therefore differ.
 */
export const RECLASSIFIED: InvestHistory = {
  assets: [...FIXTURE.assets, { key: 'instrument:5', name: 'Balanced fund', ticker: 'BAL', asset_class: 'fund' }],
  weeks: FIXTURE.weeks.map((w, i) => ({
    ...w,
    assets: [...w.assets, { key: 'instrument:5', asset_class: i < 2 ? ('share' as const) : ('fund' as const), value_base: ['400.0000', '400.0000', '400.0000', '440.0000'][i] }],
  })),
}
