import { useEffect, useState, useCallback, useRef } from 'react';
import { loadVault, saveVault, vaultExists, EMPTY_VAULT, clearVault } from '../utils/vaultEncryption.js';

// Single source of truth for the vault, backed by Web Crypto encrypted localStorage.
export const useVault = () => {
  const [vault, setVaultState] = useState(EMPTY_VAULT);
  const [ready, setReady] = useState(false);
  const [hasVault, setHasVault] = useState(() => vaultExists());
  const writeQueueRef = useRef(Promise.resolve());

  useEffect(() => {
    let active = true;
    loadVault()
      .then((existing) => {
        if (!active) return;
        if (existing) {
          setVaultState(existing);
          setHasVault(true);
        }
      })
      .catch((err) => {
        console.warn('Vault load failed', err);
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const setVault = useCallback((patch) => {
    setVaultState((prev) => {
      const next = typeof patch === 'function' ? patch(prev) : { ...prev, ...patch };
      writeQueueRef.current = writeQueueRef.current
        .then(() => saveVault(next))
        .then(() => {
          setHasVault(true);
        })
        .catch((err) => {
          console.warn('Vault save failed', err);
        });
      return next;
    });
  }, []);

  const resetVault = useCallback(() => {
    clearVault();
    setVaultState(EMPTY_VAULT);
    setHasVault(false);
  }, []);

  return { vault, setVault, resetVault, ready, hasVault };
};
