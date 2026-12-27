import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export interface PageMeta {
  /** Shipment reference shown in the breadcrumb, e.g. SHP-2026-0142. */
  reference?: string;
  /** Overrides the last breadcrumb segment when a screen knows better. */
  title?: string;
}

interface PageMetaValue {
  meta: PageMeta;
  setMeta: (meta: PageMeta) => void;
}

const PageMetaContext = createContext<PageMetaValue>({ meta: {}, setMeta: () => undefined });

export function PageMetaProvider({ children }: { children: ReactNode }) {
  const [meta, setMeta] = useState<PageMeta>({});
  const value = useMemo<PageMetaValue>(() => ({ meta, setMeta }), [meta]);
  return <PageMetaContext.Provider value={value}>{children}</PageMetaContext.Provider>;
}

export function usePageMeta(): PageMeta {
  return useContext(PageMetaContext).meta;
}

/** Publish the per-screen breadcrumb detail; it clears itself on unmount. */
export function useRegisterPageMeta(meta: PageMeta): void {
  const { setMeta } = useContext(PageMetaContext);
  const reference = meta.reference;
  const title = meta.title;
  useEffect(() => {
    setMeta({ reference, title });
    return () => setMeta({});
  }, [reference, title, setMeta]);
}
