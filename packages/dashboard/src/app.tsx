import { installTips } from '@playbug/core'
import { QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { BrowserRouter, Outlet, Route, Routes } from 'react-router'
import { Gate } from './components/session'
import { Shell } from './components/shell'
import { TooltipProvider } from './components/ui'
import { createClient } from './lib/api'
import { MOUNT } from './lib/mount'
import { CapsuleView } from './routes/capsule'
import { Docs } from './routes/docs'
import { Endpoints } from './routes/endpoints'
import { Inbox } from './routes/inbox'
import { Issues } from './routes/issues'
import { MetricsView } from './routes/metrics'
import { Profile } from './routes/profile'
import { SettingsView } from './routes/settings'
import { Home, Setup } from './routes/setup'

export function App() {
  const [client] = useState(createClient)
  useEffect(installTips, [])

  return (
    <QueryClientProvider client={client}>
      {/* Mounted under a path behind some proxies, and at the root otherwise. Without this a session link renders the inbox. */}
      <BrowserRouter basename={MOUNT || '/'}>
        <TooltipProvider>
          <Routes>
            <Route path="/setup" element={<Setup />} />
            <Route
              element={
                <Gate>
                  <Shell>
                    <Outlet />
                  </Shell>
                </Gate>
              }
            >
              <Route path="/" element={<Home />} />
              <Route path="/c/:id" element={<CapsuleView />} />
              <Route path="/issues" element={<Issues />} />
              <Route path="/endpoints" element={<Endpoints />} />
              <Route path="/metrics" element={<MetricsView />} />
              <Route path="/docs/qa" element={<Docs guide="qa" />} />
              <Route path="/docs/frontend" element={<Docs guide="frontend" />} />
              <Route path="/settings/:section?" element={<SettingsView />} />
              <Route path="/profile" element={<Profile />} />
              <Route path="*" element={<Inbox />} />
            </Route>
          </Routes>
        </TooltipProvider>
      </BrowserRouter>
    </QueryClientProvider>
  )
}
