import { Component, type ReactNode, type RefObject } from 'react';

import { focusBuilderTarget } from '../lib/viewport-layout.js';

interface Props {
  workspace: RefObject<HTMLDivElement>;
  classId: string;
  requested: { current: string | null };
  children: ReactNode;
}

/** A direct library opening moves between loading, recovery and the editable class.
 * Snapshot the actual focus owner before React replaces any of those subtrees. */
export class BuilderWorkspace extends Component<Props> {
  private focusEntry() {
    const target = this.props.workspace.current?.querySelector<HTMLElement>('[data-builder-entry]');
    focusBuilderTarget(target);
  }

  componentDidMount() {
    if (this.props.requested.current !== this.props.classId) return;
    this.props.requested.current = null;
    if (document.activeElement === document.body) this.focusEntry();
  }

  getSnapshotBeforeUpdate() {
    const active = document.activeElement;
    return active?.hasAttribute('data-builder-entry') &&
      this.props.workspace.current?.contains(active)
      ? active
      : null;
  }

  componentDidUpdate(_prev: Props, _state: unknown, focused: Element | null) {
    if (focused && !focused.isConnected && document.activeElement === document.body)
      this.focusEntry();
  }

  render() {
    return (
      <div
        ref={this.props.workspace}
        className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start"
      >
        {this.props.children}
      </div>
    );
  }
}
