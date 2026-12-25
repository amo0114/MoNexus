import SupportInboxPanel from '../components/support/SupportInboxPanel'
import { useSupportWorkspace } from '../components/support/SupportWorkspaceContext'
import SupportWorkspaceEmptyState from '../components/support/SupportWorkspaceEmptyState'

/**
 * `/support` entry page:
 * - On desktop (`>=1024px`) inside `SupportWorkspaceLayout`: renders a neutral empty placeholder
 *   in the right pane with ZERO automatic thread selection or `/read` requests.
 * - On mobile / tablet (`<1024px`) or standalone renders: renders the unified IM inbox list.
 */
export default function SupportPage() {
  const { inDesktopWorkspace } = useSupportWorkspace()
  if (inDesktopWorkspace) {
    return <SupportWorkspaceEmptyState />
  }
  return <SupportInboxPanel mode="page" />
}
