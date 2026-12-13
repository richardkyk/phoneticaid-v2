import { useEffect } from 'react'
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
} from '@tanstack/react-router'
import { SyncRunner } from '@/components/account-menu'
import { ImportJobPoller } from '@/components/import-job-poller'
import { Toaster } from '@/components/ui/sonner'
import { useUiStore } from '@/lib/stores/ui-store'
import type { ReadingTheme } from '@/lib/stores/ui-store'

import appCss from '../styles.css?url'

const THEME_COLORS: Record<ReadingTheme, string> = {
  jade: '#fbfdfc',
  paper: '#faf8f3',
  night: '#161c1a',
}

// Applies the persisted reading theme before first paint so Paper and Night do
// not flash Jade on page load or PWA launch.
const THEME_INIT_SCRIPT = `(function(){try{var raw=localStorage.getItem('ui-settings');if(!raw)return;var t=JSON.parse(raw).state?.theme;if(t!=='jade'&&t!=='paper'&&t!=='night')return;var r=document.documentElement;r.dataset.theme=t;r.classList.toggle('dark',t==='night');var c={jade:'#fbfdfc',paper:'#faf8f3',night:'#161c1a'}[t];var m=document.querySelector('meta[name="theme-color"]');if(m&&c)m.content=c;}catch(e){}})();`

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {
        charSet: 'utf-8',
      },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1, viewport-fit=cover',
      },
      {
        name: 'theme-color',
        content: '#fbfdfc',
      },
      {
        name: 'apple-mobile-web-app-capable',
        content: 'yes',
      },
      {
        name: 'apple-mobile-web-app-status-bar-style',
        content: 'default',
      },
      {
        name: 'apple-mobile-web-app-title',
        content: 'PhoneticAid',
      },
      {
        title: 'PhoneticAid',
      },
    ],
    links: [
      {
        rel: 'stylesheet',
        href: appCss,
      },
      {
        rel: 'apple-touch-icon',
        sizes: '180x180',
        href: '/apple-touch-icon.png',
      },
      {
        rel: 'icon',
        type: 'image/png',
        sizes: '32x32',
        href: '/favicon-32x32.png',
      },
      {
        rel: 'icon',
        type: 'image/png',
        sizes: '16x16',
        href: '/favicon-16x16.png',
      },
      {
        rel: 'manifest',
        href: '/site.webmanifest',
      },
    ],
  }),

  shellComponent: RootDocument,
  component: RootComponent,
})

function RootComponent() {
  const theme = useUiStore((state) => state.theme)

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme
    root.classList.toggle('dark', theme === 'night')
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    )
    const color = THEME_COLORS[theme] ?? THEME_COLORS.jade
    if (meta) meta.content = color
  }, [theme])

  return (
    <>
      <Outlet />
      <SyncRunner />
      <ImportJobPoller />
      <Toaster position="top-right" />
    </>
  )
}

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
