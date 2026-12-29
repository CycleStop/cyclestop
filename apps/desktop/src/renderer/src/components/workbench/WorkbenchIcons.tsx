import type { CSSProperties } from 'react'

type IconProps = {
  size?: number
  className?: string
  style?: CSSProperties
  fill?: string
}

const baseProps = (size: number, className?: string, style?: CSSProperties) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
  style,
  'aria-hidden': true as const
})

export function IconPlay({ size = 14, className, style, fill = 'currentColor' }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <polygon points="6 4 20 12 6 20 6 4" fill={fill} />
    </svg>
  )
}

export function IconArrowRight({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </svg>
  )
}

export function IconArrowUpRight({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M7 17 17 7" />
      <path d="M7 7h10v10" />
    </svg>
  )
}

export function IconBike({ size = 16, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <circle cx="18.5" cy="17.5" r="3.5" />
      <circle cx="5.5" cy="17.5" r="3.5" />
      <circle cx="15" cy="5" r="1" />
      <path d="M12 17.5V14l-3-3 4-3 2 3h2" />
    </svg>
  )
}

export function IconHeartPulse({ size = 16, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
      <path d="M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27" />
    </svg>
  )
}

export function IconGauge({ size = 16, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="m12 14 4-4" />
      <path d="M3.34 19a10 10 0 1 1 17.32 0" />
    </svg>
  )
}

export function IconMic({ size = 15, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" x2="12" y1="19" y2="22" />
    </svg>
  )
}

export function IconSun({ size = 15, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  )
}

export function IconMoon({ size = 15, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  )
}

export function IconX({ size = 16, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  )
}

export function IconSearch({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  )
}

export function IconAward({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <circle cx="12" cy="8" r="6" />
      <path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11" />
    </svg>
  )
}

export function IconImage({ size = 13, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    </svg>
  )
}

export function IconRoute({ size = 13, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <circle cx="6" cy="19" r="3" />
      <path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" />
      <circle cx="18" cy="5" r="3" />
    </svg>
  )
}

export function IconChevronRight({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  )
}

export function IconChevronLeft({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="m15 18-6-6 6-6" />
    </svg>
  )
}

export function IconCheck({ size = 13, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  )
}

export function IconRadio({ size = 13, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
      <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
      <circle cx="12" cy="12" r="2" />
      <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
      <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
    </svg>
  )
}

export function IconCloudUpload({ size = 15, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M12 13v8" />
      <path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" />
      <path d="m8 17 4-4 4 4" />
    </svg>
  )
}

export function IconHardDrive({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <line x1="22" x2="2" y1="12" y2="12" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
      <line x1="6" x2="6.01" y1="16" y2="16" />
      <line x1="10" x2="10.01" y1="16" y2="16" />
    </svg>
  )
}

export function IconWifiOff({ size = 16, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M12 20h.01" />
      <path d="M8.5 16.429a5 5 0 0 1 7 0" />
      <path d="M5 12.859a10 10 0 0 1 5.17-2.69" />
      <path d="M19 12.859a10 10 0 0 0-2.007-1.523" />
      <path d="M2 8.82a15 15 0 0 1 4.177-2.643" />
      <path d="M22 8.82a15 15 0 0 0-11.288-3.764" />
      <path d="m2 2 20 20" />
    </svg>
  )
}

export function IconRefresh({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  )
}

export function IconSparkles({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
    </svg>
  )
}

export function IconSettings({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  )
}

export function IconLogOut({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" x2="9" y1="12" y2="12" />
    </svg>
  )
}

export function IconLogIn({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
      <polyline points="10 17 15 12 10 7" />
      <line x1="15" x2="3" y1="12" y2="12" />
    </svg>
  )
}

export function IconCheckCircle({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <circle cx="12" cy="12" r="10" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  )
}

export function IconAlertTriangle({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  )
}

export function IconEdit({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  )
}

export function IconMessageSquare({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  )
}

export function IconDownload({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" x2="12" y1="15" y2="3" />
    </svg>
  )
}

export function IconFolderOpen({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" />
    </svg>
  )
}

export function IconCopy({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  )
}


export function IconClock({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.4-6" />
      <path d="M3.5 5.5v4h4" />
      <path d="M12 7.5v4.8l3.2 2" />
    </svg>
  )
}

export function IconMountain({ size = 14, className, style }: IconProps) {
  return (
    <svg {...baseProps(size, className, style)}>
      <path d="M3 18.2l5.6-8.4 3.9 4.9 3.2-4.2L21 18.2H3z" />
      <circle cx="16.8" cy="6.6" r="1.8" />
    </svg>
  )
}
