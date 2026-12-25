import { useState, type FormEvent } from 'react';
import { ArrowRight, Smartphone } from 'lucide-react';

interface RemoteLauncherProps {
  onConnect: (pin: string) => void;
}

export function RemoteLauncher({ onConnect }: RemoteLauncherProps) {
  const [pin, setPin] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = pin.replace(/\D/g, '').slice(0, 6);
    if (cleaned.length >= 4) {
      onConnect(cleaned);
    }
  };

  return (
    <main className="phone-launcher-root" id="remote-launcher">
      <form className="modal-card phone-launcher-card" onSubmit={handleSubmit}>
        <div className="remote-head-icon" style={{ margin: '0 auto 12px' }}>
          <Smartphone size={24} />
        </div>
        <h1 className="modal-title" style={{ marginBottom: 6 }}>
          CORAL BREAK 리모컨
        </h1>
        <p className="modal-sub" style={{ marginBottom: 18 }}>
          PC 화면의 4자리 PIN 번호를 입력하세요
        </p>

        <input
          id="input-remote-pin"
          className="name-input remote-launcher-input"
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={6}
          placeholder="1234"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
          autoFocus
        />

        <button
          id="btn-remote-join"
          type="submit"
          className="play-cta"
          style={{ width: '100%', justifyContent: 'center', marginTop: 14 }}
          disabled={pin.length < 4}
        >
          <span>연결하기</span>
          <ArrowRight size={18} />
        </button>
      </form>
    </main>
  );
}
