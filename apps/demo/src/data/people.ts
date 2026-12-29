import type { TableColumns } from '@matthiaslettl/m-charts';

import { loadRows } from './loadRows.ts';
import { type COLUMN_TYPES, type ColumnType, createNormal, createRandomFrom, type RowMaker, splitRows } from './rowMaker.ts';

/** Made-up people, each with a name that nobody else has. The same rows always have the same values. */
export interface PeopleRequest { readonly rows: number }

const COLUMNS = {
  city: 'u8',
  /** Days since `FIRST_DAY_MS`. */
  joined: 'u16',
  spent: 'f32',
  visits: 'u16',
} as const satisfies Record<string, ColumnType>;
type PeopleColumns = { readonly [Key in keyof typeof COLUMNS]: InstanceType<(typeof COLUMN_TYPES)[(typeof COLUMNS)[Key]]> };
export type PeopleRows = PeopleColumns & { readonly name: readonly string[] };

const FIRST_DAY_MS = Date.UTC(2016, 0, 1);
const DAYS = 3653;
const DAY_MS = 86_400_000;
const CITIES = [
  'Accra', 'Amsterdam', 'Athens', 'Auckland', 'Bangkok', 'Berlin', 'Bogota', 'Brisbane', 'Buenos Aires', 'Cairo', 'Chicago', 'Copenhagen', 'Dublin', 'Hanoi',
  'Helsinki', 'Istanbul', 'Jakarta', 'Lagos', 'Lima', 'Lisbon', 'London', 'Madrid', 'Manila', 'Melbourne', 'Mexico City', 'Montreal', 'Mumbai', 'Munich',
  'Nairobi', 'New York', 'Osaka', 'Oslo', 'Paris', 'Prague', 'Rome', 'Santiago', 'Seoul', 'Tokyo', 'Toronto', 'Vienna',
];

const split = (names: string) => names.trim().split(/\s+/u);
const FIRST_NAMES = split(`
  Ada Aisha Alma Amir Anders Anna Arjun Astrid Ava Bea Ben Bruno Carla Carlos Chen Clara Dana Daniel Diego Dina Elena Eli Elif Emil Emma Erik Esther
  Eva Farah Fatma Felix Finn Frida Gabriel Goran Grace Greta Hana Hanna Henry Hugo Ida Ines Iris Ivan Jack Jana Jin Jonas Julia Kai Karim Katja Kenji
  Kofi Lara Lea Leila Lena Leo Liam Lina Lucia Luis Maja Malik Marco Maria Mei Mia Milo Mina Nadia Nina Noah Nora Olga Oliver Omar Oscar Paula Pia
  Priya Rafael Ravi Rosa Ruth Sami Sara Selma Simon Sofia Tariq Tessa Theo Tomas Vera Victor Yuki Zoe`);
const INITIALS = split('A B C D E F G H I J K L M N O P Q R S T U V W X Y Z');
/** Every start goes with every end. */
const STARTS = split(`
  Acker Alder Apple Ash Bach Beck Berg Birken Black Blum Brand Bright Brook Brown Burn Cal Carl Cedar Clear Cold Cran Dal East Eber Edel Elm Fair Falk
  Fern Field Forst Frost Glen Gold Green Hall Hart Hazel Hein High Holm Horn Kern King Lang Lind Long Lund Marsh Mill Moor Nord North Oak Oster Ravn Red
  Rosen Sand Silver South Stein Stern Stone Strand Sund Wald West White Winter`);
const ENDS = split(`
  aker as bank beck berg bird blom born bridge brook burg bury bush by croft dahl dale den er eri es feld field ford gaard gate ham hart haus haven heim hill
  holm holt hurst kamp land lee ley lund man mark mere more ner os quist ridge sen shaw son stad strom thal ton well`);

const FIRST = FIRST_NAMES.flatMap((name) => INITIALS.map((initial) => `${name} ${initial}. `));
const LAST = STARTS.flatMap((start) => ENDS.map((end) => start + end));
/** Different names, more than any table asks for. */
export const PEOPLE = FIRST.length * LAST.length;
/** Shares no factor with `PEOPLE`, so that no name comes twice and neighbors look different. */
const STRIDE = 7_368_787;

export function getName(row: number): string {
  const place = row * STRIDE % PEOPLE;
  return FIRST[place % FIRST.length]! + LAST[Math.floor(place / FIRST.length)]!;
}

/** How long the page makes names before it has a look at everything else. */
const STEP_MS = 8;

/** Texts belong to the page alone, so it makes them itself. */
async function makeNames(rows: number, signal: AbortSignal): Promise<string[]> {
  const names = new Array<string>(rows);
  let started = performance.now();
  for (let row = 0; row < rows; row += 1) {
    names[row] = getName(row);
    if (row % 8192 !== 0 || performance.now() - started < STEP_MS) continue;
    await new Promise((resolve) => setTimeout(resolve));
    signal.throwIfAborted();
    started = performance.now();
  }
  return names;
}

const SEED = 40_117;
/** No person takes more random numbers. */
const NUMBERS_PER_PERSON = 8;
export const peopleRowMaker: RowMaker<PeopleRequest, PeopleColumns> = {
  countRows: ({ rows }) => rows,
  getColumns: () => COLUMNS,
  kind: 'people',
  start({ rows }) {
    const starts = splitRows(rows);
    return {
      starts,
      fill(chunk, batch) {
        for (let row = 0; row < batch.city.length; row += 1) {
          const random = createRandomFrom(SEED, (starts[chunk]! + row) * NUMBERS_PER_PERSON);
          const normal = createNormal(random);
          batch.city[row] = Math.floor(random() * CITIES.length);
          batch.joined[row] = Math.floor(Math.sqrt(random()) * DAYS);
          const visits = Math.round(Math.exp(2.4 + normal() * 0.9));
          batch.visits[row] = visits;
          batch.spent[row] = Math.round(visits * (8 + random() * 40) * 100) / 100;
        }
      },
    };
  },
};

export async function loadPeople(rows: number, signal: AbortSignal): Promise<PeopleRows> {
  const [columns, name] = await Promise.all([loadRows(peopleRowMaker, { rows }, signal), makeNames(rows, signal)]);
  return { ...columns, name };
}

/** Their titles are up to the table, which can show them in another language. */
export const createPeopleColumns = (people: PeopleRows): TableColumns => ({
  axisByColumn: {
    city: {
      categories: CITIES.map((value, encoded) => ({ encoded, label: value, value })),
      columnKey: 'city', domain: { max: CITIES.length - 0.5, min: -0.5 }, kind: 'categorical', parameterName: 'city', title: 'City',
    },
    joined: {
      columnKey: 'joined', datetimeOriginNs: `${FIRST_DAY_MS}000000`, datetimeOriginNsBigInt: BigInt(FIRST_DAY_MS) * 1_000_000n,
      domain: { max: DAYS, min: 0 }, encodedScaleMs: DAY_MS, epochNsValues: [], kind: 'datetime-ns', parameterName: 'joined', title: 'Joined',
    },
  },
  rowCount: people.name.length,
  values: { ...people },
});
