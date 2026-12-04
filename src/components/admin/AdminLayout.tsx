import { useEffect, useState } from 'react'
import { Outlet } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { AdminSidebar } from './AdminSidebar'
import { AdminHeader } from './AdminHeader'
import {
  PENDING_PUBLISH_EVENT,
  hasPendingPublish,
  publishCatalogToServer,
  startPendingPublishRetry,
} from '../../services/adminStore'

export function AdminLayout() {
  const [mobileOpen, setMobileOpen] = useState(false)

  const [pending, setPending] = useState(() => hasPendingPublish())
  const [storageFull, setStorageFull] = useState(false)
  const [retrying, setRetrying] = useState(false)

  useEffect(() => {
    startPendingPublishRetry()
    const onPending = () => setPending(hasPendingPublish())
    const onStorageFull = () => setStorageFull(true)
    window.addEventListener(PENDING_PUBLISH_EVENT, onPending)
    window.addEventListener('verissimo-storage-full', onStorageFull)
    return () => {
      window.removeEventListener(PENDING_PUBLISH_EVENT, onPending)
      window.removeEventListener('verissimo-storage-full', onStorageFull)
    }
  }, [])

  const retryNow = async () => {
    setRetrying(true)
    await publishCatalogToServer()
    setRetrying(false)
  }

  return (
    <div className="admin-shell min-h-screen bg-off-white/60 flex overflow-x-hidden w-full max-w-[100vw]">
      {/* Desktop sidebar */}
      <div className="hidden lg:block fixed inset-y-0 left-0 z-30">
        <AdminSidebar />
      </div>

      {/* Mobile drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-graphite/40 z-40 lg:hidden"
              onClick={() => setMobileOpen(false)}
            />
            <motion.div
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'tween', duration: 0.3 }}
              className="fixed inset-y-0 left-0 w-[min(85vw,16rem)] z-50 lg:hidden"
            >
              <AdminSidebar mobile onClose={() => setMobileOpen(false)} />
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <div className="flex-1 lg:ml-64 flex flex-col min-h-screen min-w-0 w-full overflow-x-hidden">
        <AdminHeader onMenuClick={() => setMobileOpen(true)} />
        {pending && (
          <div role="status" className="mx-4 mt-4 sm:mx-6 lg:mx-8 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex flex-wrap items-center gap-3">
            <span className="flex-1 min-w-0">
              Alterações ainda não chegaram ao site. Elas estão salvas neste navegador e serão reenviadas automaticamente. Não feche esta aba até sincronizar.
            </span>
            <button type="button" onClick={retryNow} disabled={retrying} className="admin-btn-secondary text-xs px-3 py-1.5 disabled:opacity-50">
              {retrying ? 'Enviando…' : 'Tentar agora'}
            </button>
          </div>
        )}
        {storageFull && (
          <div role="alert" className="mx-4 mt-4 sm:mx-6 lg:mx-8 rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">
            O navegador ficou sem espaço e a última alteração pode não ter sido salva. Clique em "Salvar e publicar no site" agora e, se persistir, avise o suporte antes de fechar a aba.
          </div>
        )}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 min-w-0 w-full overflow-x-hidden">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
