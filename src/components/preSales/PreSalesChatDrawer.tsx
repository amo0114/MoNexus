import SideSheet from '../ui/SideSheet'
import PreSalesChatPanel, { type PreSalesChatPanelProps } from './PreSalesChatPanel'

export interface PreSalesChatDrawerProps extends PreSalesChatPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title?: string
}

/** Desktop right-side drawer host for buyer pre-sales conversations. */
export default function PreSalesChatDrawer({
  open,
  onOpenChange,
  title,
  ...panelProps
}: PreSalesChatDrawerProps) {
  return (
    <SideSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title ?? (panelProps.merchantName ? `售前咨询 · ${panelProps.merchantName}` : '售前咨询')}
      description={panelProps.conversationNo ?? '向店铺咨询商品规格、使用方式与服务说明'}
      testId="presales-chat-drawer"
    >
      {open && <PreSalesChatPanel {...panelProps} />}
    </SideSheet>
  )
}
