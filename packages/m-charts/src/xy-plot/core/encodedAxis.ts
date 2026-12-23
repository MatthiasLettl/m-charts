import type { XyRange, XySelectionSource, XyTypedNumericArray } from './types.js';

export type XyEncodedAxisKind =
  | 'numeric'
  | 'categorical'
  | 'boolean'
  | 'datetime-ns';

export interface XyEncodedAxisBase {
  columnKey: string;
  domain: XyRange;
  kind: XyEncodedAxisKind;
  parameterName: string;
  source?: XySelectionSource;
  title: string;
  unit?: string;
}

export interface XyNumericAxis extends XyEncodedAxisBase {
  encodedOffset?: number;
  encodedScale?: number;
  indexDisplay?: {
    sourceAxis?: XyEncodedAxis;
    sourceValues: XyTypedNumericArray;
  };
  kind: 'numeric';
}

export interface XyCategoricalAxis extends XyEncodedAxisBase {
  categories: readonly {
    encoded: number;
    label: string;
    value: string;
  }[];
  kind: 'categorical' | 'boolean';
}

export interface XyDatetimeNsAxis extends XyEncodedAxisBase {
  datetimeOriginNs: string;
  datetimeOriginNsBigInt: bigint;
  encodedScaleMs?: number;
  epochNsValues: readonly string[];
  kind: 'datetime-ns';
}

export type XyEncodedAxis =
  | XyNumericAxis
  | XyCategoricalAxis
  | XyDatetimeNsAxis;
