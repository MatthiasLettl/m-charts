/** Zero-specificity defaults, so that any rule of the application wins. They follow the text color of the page. */
export const TABLE_STYLES = `
:where(.table-plot-host){overflow:hidden;outline:none;-webkit-tap-highlight-color:transparent}
:where(.table-plot-host:focus-visible:not([data-pointer-focus])){box-shadow:inset 0 0 0 2px #2563eb}
:where(.table-plot-header){background:rgb(100 116 139/.08);border-bottom:1px solid rgb(100 116 139/.3);font-size:12px;font-weight:600;line-height:1.2;user-select:none;-webkit-user-select:none}
:where(.table-plot-select-all){display:flex;align-items:center;justify-content:center;cursor:pointer}
:where(.table-plot-checkbox){appearance:none;-webkit-appearance:none;position:relative;box-sizing:border-box;width:16px;height:16px;margin:0;border:1.5px solid rgb(100 116 139);border-radius:4px;cursor:pointer}
:where(.table-plot-checkbox:checked,.table-plot-checkbox:indeterminate){border-color:transparent;background:var(--table-plot-checkbox,#b27d00) border-box}
:where(.table-plot-checkbox:checked)::after{content:"";position:absolute;left:4px;top:1px;width:3px;height:7px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}
:where(.table-plot-checkbox:indeterminate)::after{content:"";position:absolute;left:3px;top:5.5px;width:7px;height:2px;background:#fff}
:where(.table-plot-checkbox:focus-visible){outline:2px solid #2563eb;outline-offset:2px}
:where(.table-plot-element){display:flex;align-items:center;overflow:hidden;padding:0 10px;white-space:nowrap;user-select:none;-webkit-user-select:none}
:where(.table-plot-element[hidden],.table-plot-elements[hidden]){display:none}
:where(.table-plot-element-column[data-align=right]>.table-plot-element){justify-content:flex-end}
:where(.table-plot-element-column[data-align=center]>.table-plot-element){justify-content:center}
:where(.table-plot-column){display:flex;align-items:center;gap:4px;padding:0 10px;cursor:default}
:where(.table-plot-column[data-sortable]){cursor:pointer}
:where(.table-plot-column[data-sortable]:hover){background:rgb(100 116 139/.1)}
:where(.table-plot-column[data-align=right] .table-plot-column-title){justify-content:flex-end}
:where(.table-plot-column[data-moving]){background:rgb(37 99 235/.16)}
:where(.table-plot-column[data-focused]){box-shadow:inset 0 0 0 2px #2563eb}
:where(.table-plot-column-title){display:flex;flex:1 1 0;min-width:0;align-items:baseline;gap:4px}
:where(.table-plot-column-label){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
:where(.table-plot-column-unit){flex:none;font-weight:400;opacity:.65}
:where(.table-plot-column-sort){flex:none;align-self:center;width:8px;height:8px;color:#2563eb}
:where(.table-plot-column-sort[hidden]){display:none}
:where(.table-plot-column-sort-rank){flex:none;font-size:10px;font-weight:500;opacity:.65}
:where(.table-plot-host[data-ordering] .table-plot-column-sort){animation:table-plot-pulse 1s ease-in-out infinite}
:where(.table-plot-column-slot){display:flex;flex:none;align-items:center;max-width:100%}
:where(.table-plot-column-slot:empty){display:none}
:where(.table-plot-column-resizer){cursor:col-resize}
:where(.table-plot-column-resizer)::after{content:"";position:absolute;top:25%;bottom:25%;left:50%;width:1px;background:rgb(100 116 139/.4)}
:where(.table-plot-column-resizer:hover,.table-plot-column-resizer[data-active])::after{top:0;bottom:0;width:2px;background:#2563eb}
:where(.table-plot-scrollbar){background:rgb(100 116 139/.08);touch-action:none}
:where(.table-plot-scrollbar-thumb){border-radius:7px;background:rgb(100 116 139/.5);background-clip:content-box;padding:3px}
:where(.table-plot-scrollbar:hover .table-plot-scrollbar-thumb,.table-plot-scrollbar-thumb[data-active]){background-color:rgb(100 116 139/.8)}
@media (pointer:coarse){:where(.table-plot-host){--table-plot-resizer:28px}}
@keyframes table-plot-pulse{50%{opacity:.25}}
@media (prefers-reduced-motion:reduce){:where(.table-plot-host[data-ordering] .table-plot-column-sort){animation:none;opacity:.4}}
`;
