import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { Layout } from '@/components/Layout'
import { DeviceProvider } from '@/lib/hooks/useDevice'
import { DevicePage } from '@/pages/DevicePage'
import { ReadCardPage } from '@/pages/ReadCardPage'
import { WriteCardPage } from '@/pages/WriteCardPage'
import { KeyCrackPage } from '@/pages/KeyCrackPage'
import { WalletPage } from '@/pages/WalletPage'
import { SettingsPage } from '@/pages/SettingsPage'

export default function App() {
  return (
    <DeviceProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<DevicePage />} />
            <Route path="read" element={<ReadCardPage />} />
            <Route path="write" element={<WriteCardPage />} />
            <Route path="keys" element={<KeyCrackPage />} />
            <Route path="wallet" element={<WalletPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </DeviceProvider>
  )
}
