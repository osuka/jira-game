import React from 'react';

// Original icons released under CC0-1.0. See README.md.
const paths = {
  todo: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z M7 9h10 M7 14h7',
  started: 'M8 5v14l11-7Z',
  testing: 'M9 3h6 M10 3v7l-5 8a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-8V3 M8 15h8',
  deploying: 'M12 16V4 M7 9l5-5 5 5 M4 16v4h16v-4',
  done: 'M4 12l5 5L20 6',
  'wont-do': 'M6 6l12 12 M18 6 6 18',
  blocked: 'M12 3 2.5 20h19L12 3Z M12 9v5 M12 17h.01',
  grip: 'M9 5h.01 M15 5h.01 M9 12h.01 M15 12h.01 M9 19h.01 M15 19h.01',
  down: 'm6 9 6 6 6-6',
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}
