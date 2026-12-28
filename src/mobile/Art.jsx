import React, { useId } from 'react'

// A continuous orchard landscape, drawn to meet the arched edge of the card below.
function Windmill({ x, y, f = 1, bearing = 7 }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${f})`}>
      <path d="M-1.8 0H2L4 83H-3.5Z" fill="#8588c8" />
      <path d="M-1.8 0H.2L.8 83H-3.5Z" fill="#f9fbff" />
      {[0, 120, 240].map((turn) => (
        <g key={turn} transform={'rotate(' + (turn + bearing) + ')'}>
          <path d="M-1 0Q-6-12 -1 -36L.5 -52Q2-53 2-45L2.4-11 1 0Z" fill="#fff" />
          <path d="M.5-52L2.2-44 3-13 .7 0H0L.7-12Z" fill="#b0b6f1" />
          <path d="M-1.3-32l2.5-10m-3.5 18l2.6-8" opacity=".72" stroke="#e6ebff" strokeWidth=".7" />
        </g>
      ))}
      <circle r="4.4" cy="1.2" fill="#8389ca" />
      <circle r="4.2" fill="white" />
      <circle r="1.5" fill="#c5cdf8" />
    </g>
  )
}

function Tree({ x, y, h, fill }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${h / 28})`}>
      <path fill={fill} d="M0-32C-3-31-9-15-8-9Q-7-3 0-3Q8-3 8-11C7-21 2-33 0-32Z" />
      <path d="M0-19v20M0-11l4-5" fill="none" stroke="#426891" strokeWidth="1.6" strokeLinecap="round" />
    </g>
  )
}

export default function Art({ evening = false }) {
  const prefix = 'mv-art-' + useId()
  const color = (id) => 'url(#' + prefix + id + ')'
  const gradient = (id, first, end, x1 = '0', y1 = '0', x2 = '1', y2 = '0') => (
    <linearGradient id={prefix + id} x1={x1} y1={y1} x2={x2} y2={y2}>
      <stop stopColor={first} />
      <stop offset="1" stopColor={end} />
    </linearGradient>
  )
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      className="mv-art"
      viewBox="0 0 480 216"
      preserveAspectRatio="xMaxYMax slice"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={prefix + 'sky'} x1=".32" y1="0" x2=".91" y2=".95">
          <stop stopColor="#eaefff" />
          <stop offset=".6" stopColor={evening ? '#d7d7ff' : '#d1e8ff'} />
          <stop offset="1" stopColor={evening ? '#ffe6ce' : '#ffe9cf'} />
        </linearGradient>
        <linearGradient id={prefix + 'wash'} x1="0" y1="0" x2="1" y2=".11">
          <stop stopColor="#eaefff" />
          <stop offset=".33" stopColor="#eaefff" stopOpacity=".89" />
          <stop offset=".64" stopColor="#eaefff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={prefix + 'edge'} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#eaefff" />
          <stop offset=".9" stopColor="#eaefff" stopOpacity="0" />
        </linearGradient>
        {gradient('sun', '#fff7d4', evening ? '#ffbe76' : '#ffd077', '.6', '0', '.4', '1')}
        {gradient('hill', '#b4c6f5', '#9392ea')}
        {gradient('jade', '#80ebc8', '#35b7ad', '.46', '0', '.92', '.74')}
        {gradient('ridge', '#a19cf8', '#7369d8', '.44', '0', '.92', '.52')}
        {gradient('dark', '#675cce', '#5144ae')}
        <clipPath id={prefix + 'farm'}>
          <path d="M201 223C298 158 386 187 492 121V225Z" />
        </clipPath>
        <clipPath id={prefix + 'front'}>
          <path d="M-10 185C98 114 172 143 271 181Q357 217 493 158V229H-10Z" />
        </clipPath>
      </defs>
      <path fill={color('sky')} d="M0 0H480V216H0Z" />
      <circle cx="357" cy="107" r="68" fill="#fff7d8" opacity=".2" />
      <circle cx="357" cy="107" r="54" fill="#fff7d8" opacity=".46" />
      <circle cx="357" cy="107" r="40" fill={color('sun')} />
      <path
        fill="#fff"
        opacity=".86"
        d="M201 58q8-4 21-4c5-10 17-11 23-9 5-17 35-20 40-3 10 0 18 3 21 9q15 1 22 7Z"
      />
      <path fill="#fff" opacity=".65" d="M391 89l19-3q7-11 19-7c6-10 25-12 33 2q14 0 22 8Z" />
      <path
        fill="#fff"
        opacity=".9"
        d="M259 106q9-3 15-3c5-8 13-9 20-5q11-22 31-5c9 1 14 4 17 9q17 1 20 4Z"
      />
      <g fill="none" stroke="#7376bb" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M304 64q5 0 8 4 2-5 8-6m5-8q4-1 6 2 3-5 7-5" />
        <path d="M286 75q4-1 7 3 1-4 6-5" />
      </g>
      <path
        fill="#bec8f5"
        d="M66 133Q169 131 217 106C254 87 275 131 313 119S377 114 395 104Q434 80 490 110V224H66Z"
      />
      <path
        fill={color('hill')}
        d="M111 163C185 105 234 132 282 128Q316 122 345 133C391 146 439 93 497 94V225H111Z"
      />
      <Windmill x={257} y={118} f={0.43} bearing={-21} />
      <Windmill x={435} y={93} f={0.6} bearing={23} />
      <path fill={color('ridge')} d="M112 171C198 144 225 122 280 141S354 172 409 126L480 114V230H112Z" />
      <Windmill x={378} y={78} f={1.03} bearing={-16} />
      <path fill="#83dccc" d="M67 170Q201 120 279 158C337 185 445 131 492 132V226H67Z" />
      <g clipPath={color('farm')}>
        <path fill={color('jade')} d="M200 122H491V230H200Z" />
        <g stroke="#c9ffe4" fill="none" strokeWidth="1.6" opacity=".86">
          {[0, 5, 11, 18, 27, 38].map((n) => (
            <path key={n} d={`M207 ${219 + n}C290 ${161 + n} 387 ${193 + n} 492 ${125 + n}`} />
          ))}
        </g>
      </g>
      {[
        [289, 165, 11],
        [300, 165, 18],
        [308, 165, 13],
        [332, 164, 10],
        [402, 159, 13],
        [410, 155, 21],
        [421, 151, 12],
        [464, 133, 23],
        [473, 132, 31],
        [480, 131, 20],
      ].map(([x, y, h], i) => (
        <Tree key={x} x={x} y={y} h={h} fill={i % 2 ? '#319e9b' : '#277f94'} />
      ))}
      <g transform="translate(312 149) scale(.75)">
        <path fill="#f6efde" d="M0 9L10 0 22 9V22H0Z" />
        <path fill="#fffef4" d="M22 9H41V22H22Z" />
        <path fill="#7251a2" d="M-3 10L10-2H33L44 10H21L10 2 1 10Z" />
        <path fill="#986bc9" d="M10-2H33L44 9H22Z" />
        <path fill="#5a66a8" d="M7 14H13V22H7ZM27 13H31V17H27ZM34 13H38V17H34Z" />
      </g>
      <path fill="#8278e4" d="M15 160Q147 107 299 173C388 211 452 148 497 159V230H15Z" />
      <path fill="#b2afea" d="M253 183Q318 145 365 180Q333 162 290 184Z" opacity=".84" />
      <g clipPath={color('front')}>
        <path fill={color('dark')} d="M-5 129H490V229H-5Z" />
        <g stroke="#c2b6ff" strokeWidth="1.5" fill="none" opacity=".65">
          {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => (
            <path key={i} d={`M${130 + i * 6} 130Q${190 + i * 15} 161 ${-80 + i * 55} 231`} />
          ))}
        </g>
      </g>
      <path fill={color('wash')} d="M0 0H480V216H0Z" />
      <path fill={color('edge')} d="M0 0H480V60H0Z" />
    </svg>
  )
}
