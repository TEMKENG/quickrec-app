/* Small local line-icon vocabulary. Decorative SVGs never enter the tab order. */
const QUICKREC_ICONS = {
 record:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
 screen:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
 screencam:'<rect x="2" y="3" width="18" height="14" rx="2"/><path d="M7 21h8m-4-4v4"/><circle cx="18" cy="16" r="5"/><path d="M16 16h4m-2-2v4"/>',
 camera:'<rect x="2" y="6" width="14" height="12" rx="3"/><path d="m16 10 5-3v10l-5-3z"/>',
 library:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
 wave:'<path d="M2 10v4m4-8v12m4-15v18m4-14v10m4-13v16m4-10v4"/>',
 shield:'<path d="m12 2 8 3v6c0 6-8 11-8 11S4 17 4 11V5z"/><path d="m8 12 3 3 5-6"/>',
 settings:'<path d="m9 3 1-1h4l1 3 3 1 3 1v4l-2 2-1 3 1 3-3 2-3-1-3 1-3-2-1-3-2-2v-4l3-1z"/><circle cx="12" cy="12" r="3"/>',
 folder:'<path d="M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
 search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
 trash:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
 play:'<path d="m8 4 12 8-12 8z"/>',
 text:'<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7m-7 4h7"/>',
 mic:'<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M6 10v2a6 6 0 0 0 12 0v-2m-6 8v4m-3 0h6"/>',
 audio:'<path d="m3 9 5 0 5-5v16l-5-5H3zM17 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
 pause:'<path d="M8 4v16M16 4v16"/>',
 stop:'<rect x="5" y="5" width="14" height="14" rx="2"/>',
 close:'<path d="m6 6 12 12M6 18 18 6"/>'
};
function icon(name) { return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${QUICKREC_ICONS[name] || QUICKREC_ICONS.record}</svg>`; }
function renderIcons(root=document) { for(const el of root.querySelectorAll('[data-icon]')) el.innerHTML=icon(el.dataset.icon); }
renderIcons();
