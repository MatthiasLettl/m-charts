import { categoryDomain, type ChartColumns, type ExplorerTable, type TableColumn } from './explorerTable.ts';

/** What the plots show at first. */
export const TAXI_CHARTS: ChartColumns = {
  axes: ['hour', 'distance', 'duration', 'fare', 'tip'],
  color: 'zone',
  histograms: ['hour', 'duration', 'tip'],
  x: 'distance',
  y: 'fare',
};

const round = (value: number) => Math.round(value * 100) / 100;

/** Made-up rides with patterns to discover. The same count always gives the same rides. */
export function createTaxiRides(count: number): ExplorerTable {
  let seed = 20_261;
  const random = () => (seed = seed * 48_271 % 2_147_483_647) / 2_147_483_647;
  const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
  const distance = new Float32Array(count);
  const duration = new Float32Array(count);
  const fare = new Float32Array(count);
  const hour = new Float32Array(count);
  const tip = new Float32Array(count);
  const zones = new Uint8Array(count);
  for (let ride = 0; ride < count; ride += 1) {
    const pick = random();
    const zone = pick < 0.68 ? 0 : pick < 0.86 ? 1 : 2;
    // Morning and evening rush hours, a quieter day and a few rides at night.
    const part = random();
    const time = part < 0.28 ? 8.3 + normal() * 1.1 : part < 0.62 ? 18.2 + normal() * 1.9 : random() * 24;
    const at = ((time % 24) + 24) % 24;
    const night = at < 5 || at >= 22;
    const rush = Math.exp(-(((at - 8.3) / 1.5) ** 2)) + Math.exp(-(((at - 18.2) / 2) ** 2));
    const kilometers = zone === 0 ? 0.6 + Math.abs(normal()) * 3.2
      : zone === 1 ? 7 + Math.abs(normal()) * 7 : 23 + normal() * 1.6;
    const speed = [21, 34, 46][zone]! * (night ? 1.3 : 1 - 0.35 * rush) * (0.85 + random() * 0.3);
    const minutes = 1.5 + kilometers / speed * 60;
    // Airport rides have a fixed price for most drivers.
    const metered = (3.9 + kilometers * 2.1 + minutes * 0.35) * (night ? 1.25 : 1) * (0.95 + random() * 0.1);
    hour[ride] = round(at);
    distance[ride] = round(Math.min(40, kilometers));
    duration[ride] = round(Math.min(100, minutes));
    fare[ride] = round(Math.min(120, zone === 2 && random() < 0.7 ? 59 + normal() * 0.6 : metered));
    tip[ride] = random() < 0.24 ? 0 : round(Math.min(40, Math.max(0, (zone === 2 ? 17 : 12) + normal() * 4.5)));
    zones[ride] = zone;
  }
  const number = (key: string, label: string, unit: string, max: number, values: Float32Array): TableColumn =>
    ({ decimals: 2, domain: { max, min: 0 }, key, kind: 'number', label, unit, values });
  return {
    columns: [
      number('hour', 'Hour', 'h', 24, hour),
      number('distance', 'Distance', 'km', 40, distance),
      number('duration', 'Duration', 'min', 100, duration),
      number('fare', 'Fare', '€', 120, fare),
      number('tip', 'Tip', '%', 40, tip),
      {
        categories: ['City', 'Suburbs', 'Airport'], domain: categoryDomain(3),
        key: 'zone', kind: 'category', label: 'Zone', values: zones,
      },
    ],
    name: 'Taxi rides', rowCount: count, rowsLabel: 'simulated rides',
  };
}
