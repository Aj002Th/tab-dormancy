import { useEffect, useState } from 'preact/hooks';
import { getInstallInfo } from '../platform/install-info';

export function useUnpackedBuild(): boolean {
  const [unpacked, setUnpacked] = useState(false);
  useEffect(() => {
    let alive = true;
    void getInstallInfo().then((info) => {
      if (alive) setUnpacked(info.unpacked);
    });
    return () => {
      alive = false;
    };
  }, []);
  return unpacked;
}
