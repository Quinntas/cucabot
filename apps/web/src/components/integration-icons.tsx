export function JiraIcon({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <defs>
        <linearGradient id="jira-a" x1="98%" x2="58%" y1="0%" y2="41%">
          <stop offset="18%" stopColor="#0052CC" />
          <stop offset="100%" stopColor="#2684FF" />
        </linearGradient>
        <linearGradient id="jira-b" x1="100%" x2="55%" y1="0%" y2="44%">
          <stop offset="18%" stopColor="#0052CC" />
          <stop offset="100%" stopColor="#2684FF" />
        </linearGradient>
      </defs>
      <path
        fill="#2684FF"
        d="M22.35 11.42 12.93 2 12 1.07 4.91 8.16 1.65 11.42a.82.82 0 0 0 0 1.16l6.48 6.49L12 22.93l7.09-7.09.11-.11 3.15-3.15a.82.82 0 0 0 0-1.16ZM12 15.22 8.78 12 12 8.78 15.22 12 12 15.22Z"
      />
      <path fill="url(#jira-a)" d="M12 8.78a5.42 5.42 0 0 1-.03-7.65L4.9 8.19l3.87 3.87L12 8.78Z" />
      <path
        fill="url(#jira-b)"
        d="M15.23 11.99 12 15.22a5.43 5.43 0 0 1 0 7.68l7.11-7.1-3.88-3.81Z"
      />
    </svg>
  );
}

export function ClickUpIcon({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <defs>
        <linearGradient id="clickup-top" x1="0%" x2="100%" y1="50%" y2="50%">
          <stop offset="0%" stopColor="#FF02F0" />
          <stop offset="100%" stopColor="#FFC800" />
        </linearGradient>
        <linearGradient id="clickup-bot" x1="0%" x2="100%" y1="50%" y2="50%">
          <stop offset="0%" stopColor="#8930FD" />
          <stop offset="100%" stopColor="#49CCF9" />
        </linearGradient>
      </defs>
      <path
        fill="url(#clickup-top)"
        d="m12 2.4 8.5 7.3-2.55 2.95L12 7.52 6.05 12.65 3.5 9.7 12 2.4Z"
      />
      <path
        fill="url(#clickup-bot)"
        d="M4.2 16.55 7.35 14.1c1.3 1.7 2.86 2.55 4.65 2.55s3.31-.84 4.58-2.52l3.18 2.41c-1.97 2.66-4.63 4.06-7.76 4.06-3.13 0-5.82-1.39-7.8-4.05Z"
      />
    </svg>
  );
}

export function NotionIcon({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M4.46 4.22c.78.63 1.07.58 2.54.49l13.8-.83c.3 0 .05-.29-.05-.34L18.46 1.9c-.58-.44-1.36-.97-2.83-.87L2.27 2c-.49.05-.58.29-.39.49l2.58 1.73Zm.83 3.22v14.53c0 .78.39 1.07 1.27 1.02l15.17-.88c.88-.05.98-.58.98-1.22V6.47c0-.63-.24-.98-.78-.93l-15.85.93c-.58.05-.79.34-.79.97Zm14.98.78c.1.44 0 .88-.44.93l-.73.15v10.73c-.63.34-1.22.54-1.71.54-.78 0-.98-.24-1.56-.98l-4.78-7.51v7.27l1.51.34s0 .88-1.22.88l-3.36.2c-.1-.2 0-.68.34-.78l.88-.24V10.1l-1.22-.1c-.1-.44.15-1.07.83-1.12l3.61-.24 4.97 7.61V9.51l-1.27-.15c-.1-.54.29-.93.78-.98l3.38-.16ZM1.9 1.24 15.81.22c1.71-.15 2.15-.05 3.22.73l4.44 3.12c.73.54.98.68.98 1.27v16.92c0 1.07-.39 1.71-1.76 1.8l-16.14.98c-1.02.05-1.51-.1-2.05-.78L1.22 20c-.58-.78-.83-1.37-.83-2.05V2.95c0-.88.39-1.61 1.51-1.71Z" />
    </svg>
  );
}

export function SlackIcon({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path
        fill="#E01E5A"
        d="M5.54 15.14a2.27 2.27 0 1 1-2.27-2.27h2.27v2.27Zm1.14 0a2.27 2.27 0 1 1 4.54 0v5.69a2.27 2.27 0 1 1-4.54 0v-5.69Z"
      />
      <path
        fill="#36C5F0"
        d="M8.95 5.54a2.27 2.27 0 1 1 2.27-2.27v2.27H8.95Zm0 1.14a2.27 2.27 0 1 1 0 4.54H3.27a2.27 2.27 0 1 1 0-4.54h5.68Z"
      />
      <path
        fill="#2EB67D"
        d="M18.55 8.95a2.27 2.27 0 1 1 2.27 2.27h-2.27V8.95Zm-1.14 0a2.27 2.27 0 1 1-4.54 0V3.27a2.27 2.27 0 1 1 4.54 0v5.68Z"
      />
      <path
        fill="#ECB22E"
        d="M15.14 18.55a2.27 2.27 0 1 1-2.27 2.27v-2.27h2.27Zm0-1.14a2.27 2.27 0 1 1 0-4.54h5.69a2.27 2.27 0 1 1 0 4.54h-5.69Z"
      />
    </svg>
  );
}
