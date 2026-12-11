/* Small local line-icon vocabulary (24px grid, 1.6 stroke). Decorative SVGs never enter the tab order. */
const QUICKREC_ICONS = {
 record:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/>',
 screen:'<rect x="3" y="4" width="18" height="12.5" rx="2"/><path d="M8.5 20.5h7M12 16.5v4"/>',
 screencam:'<rect x="2.5" y="3.5" width="16" height="11" rx="2"/><path d="M6.5 18.5h5"/><circle cx="17.5" cy="16.5" r="4.5"/><circle cx="17.5" cy="16.5" r="1.4"/>',
 camera:'<rect x="2.5" y="6" width="13.5" height="12" rx="3"/><path d="m16 10.5 5.5-3v9l-5.5-3z"/>',
 library:'<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
 wave:'<path d="M3 10v4M7 7v10M11 4v16M15 8v8M19 6v12"/>',
 meeting:'<path d="M4 5.5h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z"/><path d="M17 9.5h3a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-1v2.5L16.5 18.5"/>',
 shield:'<path d="m12 2.5 8 3v6c0 5.5-8 10-8 10s-8-4.5-8-10v-6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
 settings:'<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
 folder:'<path d="M3 7V5.5a1 1 0 0 1 1-1h5l2 2.5h9a1 1 0 0 1 1 1V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
 search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',
 trash:'<path d="M4 6.5h16M9.5 6.5V4h5v2.5M6 6.5l1 13.5h10l1-13.5M10 10.5v6m4-6v6"/>',
 play:'<path d="M8 5.5v13l10.5-6.5z"/>',
 text:'<path d="M6 3h8.5L19 7.5V21H6zM14 3v5h5M9 12.5h7M9 16.5h5"/>',
 mic:'<rect x="9" y="2.5" width="6" height="11.5" rx="3"/><path d="M5.5 10.5v1a6.5 6.5 0 0 0 13 0v-1M12 18v3.5"/>',
 audio:'<path d="M3.5 9.5h4l5-4.5v14l-5-4.5h-4zM16.5 8.5a5 5 0 0 1 0 7M19.5 5.5a9 9 0 0 1 0 13"/>',
 pause:'<path d="M8.5 5v14M15.5 5v14"/>',
 stop:'<rect x="6" y="6" width="12" height="12" rx="2"/>',
 close:'<path d="m6 6 12 12M18 6 6 18"/>',
 shape:'<circle cx="8.5" cy="12" r="5.5"/><rect x="13" y="6.5" width="8" height="11" rx="2"/>',
 minus:'<path d="M6 12h12"/>',
 plus:'<path d="M12 6v12M6 12h12"/>',
 arrow:'<path d="M5 12h14M13 6l6 6-6 6"/>',
 back:'<path d="M19 12H5M11 6l-6 6 6 6"/>',
 copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4H5.5A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>',
 download:'<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
 check:'<path d="m5 12.5 4.5 4.5L19 7.5"/>',
 timer:'<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 2M9.5 2.5h5"/>',
 tune:'<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="8" cy="18" r="1.8"/>',
 chip:'<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9.5 2.5v3.5M14.5 2.5v3.5M9.5 18v3.5M14.5 18v3.5M2.5 9.5H6M2.5 14.5H6M18 9.5h3.5M18 14.5h3.5"/>',
 lock:'<rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
 keyboard:'<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7 14h10"/>',
 contrast:'<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17A8.5 8.5 0 0 0 12 3.5z" fill="currentColor"/>'
};
function icon(name) { return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${QUICKREC_ICONS[name] || QUICKREC_ICONS.record}</svg>`; }
function renderIcons(root=document) { for(const el of root.querySelectorAll('[data-icon]')) el.innerHTML=icon(el.dataset.icon); }
renderIcons();
