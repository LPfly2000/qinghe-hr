import React, { useId } from 'react'

export function Logo({ size = 36 }) {
  const id = useId()
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 40 40" fill="none">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2=".8" y2="1">
          <stop stopColor="#9385ff" />
          <stop offset="1" stopColor="#503cdf" />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="12" fill={'url(#' + id + ')'} />
      <path d="M19.5 22C19.5 13 24 8 33 8c-.9 9.3-6.2 13.7-13.5 14Z" fill="white" />
      <path d="M18 20.5C11.7 20.3 8 16.9 7.5 10c6.8.3 10.5 4 10.5 10.5Z" fill="#c9ffed" />
      <path d="M19.3 32C12.4 32 8 28.3 7 21.2c7 0 12.3 3.3 12.3 10.8Z" fill="white" />
      <path d="M21 32c.1-5.9 4.3-9.8 10.8-10.3C30.5 28.6 27 31.4 21 32Z" fill="#c9ffed" />
    </svg>
  )
}

export function Turbine({ x, y, scale, angle }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path fill="#8786dc" d="M-1 -1h2l2 93h-6Z" />
      <path fill="white" d="M-1 -1h1l.6 93H-3Z" />
      {[0, 120, 240].map((a) => (
        <g key={a} transform={'rotate(' + (a + angle) + ')'}>
          <path fill="#fff" d="M-1.2 0l-1.7-16L-.4-55l1 1.6L2.4-17 1.1 0Z" />
          <path fill="#b1b5ee" d="M1 0L-.2-54l.8.6L2.4-17Z" />
        </g>
      ))}
      <circle fill="#9c9ee9" r="3.6" />
      <circle cx="-1" cy="-1" r="3" fill="#fff" />
    </g>
  )
}

export function Landscape() {
  const id = useId()
  const grad = (name, a, b, y = 0) => (
    <linearGradient id={id + name} x1="0" x2="1" y1={y} y2="0">
      <stop stopColor={a} />
      <stop offset="1" stopColor={b} />
    </linearGradient>
  )
  const ink = (name) => 'url(#' + id + name + ')'
  return (
    <svg
      aria-hidden="true"
      width="100%"
      height="100%"
      viewBox="0 0 800 200"
      preserveAspectRatio="none"
      style={{ display: 'block' }}
    >
      <defs>
        {grad('sky', '#efefff', '#cdd8ff', 1)}
        {grad('back', '#d4d2ff', '#a7acf3')}
        {grad('hill', '#ccc5ff', '#8375e6', 1)}
        {grad('near', '#aca1fb', '#665ad9')}
        {grad('grass', '#a8ebdc', '#72c4c6')}
        <linearGradient id={id + 'light'} x1=".5" y1="0" x2=".5" y2="1">
          <stop stopColor="#ffcb83" />
          <stop offset="1" stopColor="#fff1bf" />
        </linearGradient>
        <linearGradient id={id + 'mist'} x1="0" y1="0" x2="1" y2="0">
          <stop stopColor="#efefff" />
          <stop offset=".42" stopColor="#efefff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path fill={ink('sky')} d="M0 0h800v200H0z" />
      <circle cx="517" cy="100" r="69" fill="#fff4dd" opacity=".28" />
      <circle cx="517" cy="100" r="55" fill="#fff4dd" opacity=".45" />
      <circle cx="517" cy="100" r="43" fill={ink('light')} />
      <g fill="white" opacity=".72">
        <path d="M242 84q5-4 24-4c6-16 31-15 37-2q23-1 32 6Z" />
        <path d="M397 41q6-3 17-3c3-11 21-10 25-3q11-1 16 4l14 2Z" />
        <path d="M675 60q5-4 17-4c8-15 27-13 33-7 10-3 21 1 25 7q19 0 25 4Z" />
        <path d="M501 83q23-3 36-3c6-7 17-6 21-1l26 4Z" />
      </g>
      <path
        d="M360 73q5-1 8 4 3-6 10-6m7-15q4-1 6 3 2-4 7-4m-6 25q3-1 5 2 2-4 6-4"
        stroke="#777bc3"
        strokeWidth="1.8"
        strokeLinecap="round"
        fill="none"
      />
      <path d="M0 168Q250 147 366 104C425 83 486 140 560 102S716 130 800 62V200H0Z" fill={ink('back')} />
      <path d="M0 157C139 169 192 103 285 124S429 159 509 124 688 186 800 87V200H0Z" fill="#bebff7" />
      <Turbine x={305} y={100} scale={0.56} angle={13} />
      <Turbine x={592} y={92} scale={0.67} angle={-15} />
      <Turbine x={657} y={61} scale={1.02} angle={16} />
      <path d="M0 187Q179 168 295 138T555 154 800 109V200H0Z" fill={ink('hill')} />
      <path d="M320 200C485 177 582 135 676 126Q747 113 800 84V200Z" fill={ink('grass')} />
      <path
        d="M800 101Q750 125 668 137T441 200M800 112Q760 131 689 142T479 200M800 127Q649 153 530 200"
        stroke="#d8fff4"
        strokeWidth="1.4"
        opacity=".57"
        fill="none"
      />
      <path d="M0 197C169 186 248 148 374 151S587 208 800 170V200H0Z" fill={ink('near')} />
      <path
        d="M210 200Q368 125 566 200M320 200Q413 138 540 200M373 200Q437 146 519 200M414 200Q453 154 501 200"
        stroke="#d4ccff"
        strokeWidth="1.4"
        opacity=".55"
        fill="none"
      />
      {[
        [339, 149, 15],
        [350, 149, 26],
        [364, 150, 19],
        [697, 151, 26],
        [712, 151, 37],
        [729, 148, 23],
        [776, 142, 48],
        [794, 142, 34],
      ].map(([x, y, h]) => (
        <g key={x}>
          <path
            d={`M${x} ${y - h}q${-h * 0.54} ${h} 0 ${h}q${h * 0.54} ${-h * 0.04} 0 ${-h}`}
            fill={h < 30 ? '#6863c8' : '#5654b5'}
          />
          <path d={`M${x} ${y - h * 0.62}v${h * 0.78}`} stroke="#5654b5" strokeWidth="2" />
        </g>
      ))}
      <path d="M563 200Q673 129 800 135V200Z" fill={ink('near')} />
      <path d="M637 200Q722 150 800 150V200Z" fill="#574fc5" />
      <path fill={ink('mist')} d="M0 0h800v200H0z" />
    </svg>
  )
}
