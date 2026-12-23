import { useNavigation } from './navigation';
import { TID } from './testids';

/** Shown by any screen that needs the API key when none is stored. */
export function NoKeyNotice() {
  const navigation = useNavigation();
  return (
    <div className="card stack-sm" data-testid={TID.noKeyNotice}>
      <h3>Add your Gemini API key</h3>
      <p className="muted small">
        This app talks to Gemini with your own key. The key stays in this browser on this device.
      </p>
      <button
        type="button"
        className="btn btn-primary"
        data-testid={TID.noKeyGoSettings}
        onClick={() => navigation.go('settings')}
      >
        Open Settings
      </button>
    </div>
  );
}
