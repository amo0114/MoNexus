import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import ReviewDialog from '../../src/components/ReviewDialog'
import SideSheet from '../../src/components/ui/SideSheet'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../../src/components/ui/Dialog'
import { useAppStore } from '../../src/stores/appStore'

function FeedbackDialogs() {
  const [reviewOpen, setReviewOpen] = useState(true)
  const [parentOpen, setParentOpen] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)

  return (
    <>
      <button type="button" onClick={() => setParentOpen(true)}>打开高层弹窗</button>
      <ReviewDialog open={reviewOpen} orderId={101} mode="create" onClose={() => setReviewOpen(false)} onSaved={() => {}} />
      <Dialog open={parentOpen} onOpenChange={setParentOpen}>
        <DialogContent className="!z-[130]" data-testid="high-layer-dialog">
          <DialogTitle>高层弹窗</DialogTitle>
          <DialogDescription>用于嵌套抽屉反馈验证</DialogDescription>
          <button type="button" onClick={() => setSheetOpen(true)}>打开嵌套抽屉</button>
          <SideSheet open={sheetOpen} onOpenChange={setSheetOpen} title="嵌套抽屉" testId="nested-feedback-sheet">
            <button type="button" onClick={() => useAppStore.getState().showToast('抽屉操作失败', 'error')}>触发抽屉错误</button>
          </SideSheet>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function mountFeedbackDialogs() {
  const container = document.createElement('div')
  document.body.append(container)
  createRoot(container).render(<FeedbackDialogs />)
}
