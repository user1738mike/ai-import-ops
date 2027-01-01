type Listener = () => void;

let version = 0;
const listeners = new Set<Listener>();

/**
 * Cross-screen signal for the Control Tower register. The list itself is
 * fetched by ControlTowerPage on mount and whenever this version changes,
 * so an invalidation issued from the Verify screen (where the list is not
 * mounted) simply means the next mount refetches instead of trusting data
 * fetched before a document was deleted.
 */
export function subscribeShipmentList(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getShipmentListVersion(): number {
  return version;
}

export function invalidateShipmentList(): Promise<void> {
  version += 1;
  listeners.forEach((listener) => listener());
  return Promise.resolve();
}
