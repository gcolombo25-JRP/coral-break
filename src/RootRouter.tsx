import { useState } from 'react';
import App from './App.tsx';
import { PhoneControllerView } from './components/PhoneControllerView.tsx';
import { RemoteLauncher } from './components/RemoteLauncher.tsx';

export function RootRouter() {
  const params = new URLSearchParams(window.location.search);
  const remoteParam = params.get('remote');
  const modeParam = params.get('mode');
  const initialMode =
    modeParam === 'ws' || modeParam === 'peer' || modeParam === 'supabase'
      ? modeParam
      : 'auto';

  const [manualPin, setManualPin] = useState<string | null>(null);

  if (remoteParam !== null) {
    const activePin = remoteParam.trim() || manualPin;
    if (!activePin) {
      return <RemoteLauncher onConnect={(pin) => setManualPin(pin)} />;
    }
    return <PhoneControllerView pin={activePin} initialMode={initialMode} />;
  }

  return <App />;
}
