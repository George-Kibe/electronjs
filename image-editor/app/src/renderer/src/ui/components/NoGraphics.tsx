import { useState } from 'react';
import { Button } from './Button';

type Props = {
  /** Why nothing can be drawn. */
  reason: string;
  /** The user turned graphics acceleration off, and this computer draws nothing without it. */
  turnedOff: boolean;
  onTurnOn: () => void;
};

/**
 * Shown instead of the editor when the computer gives no WebGL2 at all (NFR-COMP-01). The Preferences are out of
 * reach here, so a choice made there can be undone on this screen.
 */
export function NoGraphics({ reason, turnedOff, onTurnOn }: Props) {
  const [turnedOn, setTurnedOn] = useState(false);
  return (
    <main role="alert" className="flex h-full items-center justify-center p-8 text-center">
      <div className="max-w-md">
        <h1 className="mb-2 text-base font-semibold">Hardware acceleration is unavailable</h1>
        <p className="text-ui-muted">{reason}</p>
        {turnedOn ? (
          <p className="mt-3">Graphics acceleration is on again. Close the app and start it once more.</p>
        ) : (
          turnedOff && (
            <>
              <p className="mt-3 mb-3">
                Graphics acceleration is turned off in Preferences, and this computer cannot draw without it.
              </p>
              <Button
                variant="primary"
                onClick={() => {
                  onTurnOn();
                  setTurnedOn(true);
                }}
              >
                Turn It On
              </Button>
            </>
          )
        )}
      </div>
    </main>
  );
}
