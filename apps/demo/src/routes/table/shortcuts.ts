const KEY_ITEMS = [
  { action: 'Move from cell to cell', keys: ['Arrow keys'] },
  { action: 'Copy the selected rows', keys: ['Ctrl', 'C'] },
] as const;
const HEADER_GROUP = {
  items: [
    { action: 'Sort by a column', keys: ['Click'] },
    { action: 'Sort by several columns', keys: ['Shift', 'Click'] },
    { action: 'Move a column', keys: ['Left drag'] },
    { action: 'Change the width', keys: ['Drag its edge'] },
    { action: 'Fit the width', keys: ['Double click on its edge'] },
  ],
  label: 'Header',
} as const;

/** Cell gestures replace the same few shortcuts in either preset. */
export const CELL_SHORTCUTS = [
  {
    items: [
      { action: 'Focus a cell', keys: ['Click'] },
      { action: 'Select cells', keys: ['Left drag'] },
      { action: 'Add a block', keys: ['Ctrl', 'Left drag'] },
      { action: 'Extend the last block', keys: ['Shift', 'Arrow keys'] },
      { action: 'Select rows', keys: ['Right drag'] },
      { action: 'Clear cells, then rows', keys: ['Esc'] },
    ],
    label: 'Selection',
  },
  HEADER_GROUP,
  {
    items: [
      { action: 'Menu for a cell', keys: ['Right click'] },
      KEY_ITEMS[0],
      { action: 'Copy the last selection', keys: ['Ctrl', 'C'] },
    ],
    label: 'Explore',
  },
] as const;

/** What the mouse and the keys do, for each preset of gestures. */
export const SHORTCUT_GROUPS = {
  charts: [
    {
      items: [
        { action: 'Scroll', keys: ['Wheel'] },
        { action: 'Scroll sideways', keys: ['Shift', 'Wheel'] },
        { action: 'Zoom into rows', keys: ['Left drag'] },
        { action: 'Flatter or higher rows', keys: ['Ctrl', 'Wheel'] },
        { action: 'Undo a zoom', keys: ['Middle click'] },
      ],
      label: 'Viewport',
    },
    {
      items: [
        { action: 'Select rows', keys: ['Right drag'] },
        { action: 'Add to the selection', keys: ['Ctrl', 'Right drag'] },
        { action: 'Select a row', keys: ['Click'] },
        { action: 'Select up to a row', keys: ['Shift', 'Click'] },
        { action: 'Add or remove a row', keys: ['Ctrl', 'Click'] },
        { action: 'Clear the selection', keys: ['Esc'] },
      ],
      label: 'Selection',
    },
    HEADER_GROUP,
    { items: [{ action: 'Mark the row', keys: ['Shift', 'Move'] }, { action: 'Menu for a cell', keys: ['Right click'] }, ...KEY_ITEMS], label: 'Explore' },
  ],
  tables: [
    {
      items: [
        { action: 'Scroll', keys: ['Wheel'] },
        { action: 'Scroll sideways', keys: ['Shift', 'Wheel'] },
        { action: 'Zoom into rows', keys: ['Shift', 'Left drag'] },
        { action: 'Flatter or higher rows', keys: ['Ctrl', 'Wheel'] },
        { action: 'Undo a zoom', keys: ['Middle click'] },
      ],
      label: 'Viewport',
    },
    {
      items: [
        { action: 'Select rows', keys: ['Left drag'] },
        { action: 'Add to the selection', keys: ['Ctrl', 'Left drag'] },
        { action: 'Select a row', keys: ['Click'] },
        { action: 'Select up to a row', keys: ['Shift', 'Click'] },
        { action: 'Add or remove a row', keys: ['Ctrl', 'Click'] },
        { action: 'Clear the selection', keys: ['Esc'] },
      ],
      label: 'Selection',
    },
    HEADER_GROUP,
    { items: [{ action: 'Mark the row', keys: ['Move'] }, { action: 'Menu for a cell', keys: ['Right click'] }, ...KEY_ITEMS], label: 'Explore' },
  ],
} as const;
