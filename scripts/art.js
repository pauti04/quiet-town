// The Quiet Town moon, shared by the icon and store image scripts.
'use strict';

const NIGHT = '#0b1324';

// The moon over the table, on a 512 x 512 grid. `frame` sets what is behind it:
//   rounded  night sky in a rounded square, clear corners (web icons)
//   square   night sky to the edges (iOS, Play and maskable icons; the system rounds them)
//   sky      only the night sky (Android adaptive background layer)
//   none     nothing (Android adaptive foreground layer)
//   flat     plain night colour (splash screens)
// `scale` shrinks the moon toward the centre to fit a platform's safe zone.
function art({ size, frame, scale = 1, bar = true }) {
  const back = {
    rounded: '<rect width="512" height="512" rx="112" fill="url(#sky)"/>',
    square: '<rect width="512" height="512" fill="url(#sky)"/>',
    sky: '<rect width="512" height="512" fill="url(#sky)"/>',
    flat: `<rect width="512" height="512" fill="${NIGHT}"/>`,
    none: '',
  }[frame];
  const moon = frame === 'sky' ? '' : `
    <g transform="translate(256 256) scale(${scale}) translate(-256 -256)">
      <circle cx="256" cy="246" r="190" fill="url(#glow)"/>
      <circle cx="256" cy="246" r="150" fill="#eee7d0" mask="url(#crescent)"/>
      <circle cx="372" cy="138" r="7" fill="#e8c26a"/>
      <circle cx="402" cy="236" r="4.5" fill="#eee7d0" opacity="0.8"/>
      <circle cx="136" cy="118" r="4" fill="#eee7d0" opacity="0.7"/>
      ${bar ? '<rect x="96" y="402" width="320" height="6" rx="3" fill="#e8c26a" opacity="0.85"/>' : ''}
    </g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}" style="display:block">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#050a16"/>
        <stop offset="1" stop-color="#16244a"/>
      </linearGradient>
      <radialGradient id="glow">
        <stop offset="0.7" stop-color="#eee7d0" stop-opacity="0.10"/>
        <stop offset="1" stop-color="#eee7d0" stop-opacity="0"/>
      </radialGradient>
      <mask id="crescent">
        <rect width="512" height="512" fill="#000"/>
        <circle cx="256" cy="246" r="150" fill="#fff"/>
        <circle cx="318" cy="200" r="132" fill="#000"/>
      </mask>
    </defs>
    ${back}${moon}
  </svg>`;
}

module.exports = { art, NIGHT };
