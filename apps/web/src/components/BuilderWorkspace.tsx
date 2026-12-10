import { Component, type ReactNode, type RefObject } from 'react';

import { focusBuilderTarget } from '../lib/viewport-layout.js';

interface Props {
  workspace: RefObject<HTMLDivElement>;
  classId: string;
  ready: boolean;
  requested: { current: { classId: string; preferAddMusic: boolean } | null };
  children: ReactNode;
}

/** A direct library opening moves between loading, recovery and the editable class.
 * Snapshot the actual focus owner before React replaces any of those subtrees. */
export class BuilderWorkspace extends Component<Props> {
  private emptyClassId: string | null = null;

  private focusEntry() {
    const workspace = this.props.workspace.current;
    const emptyEntry =
      this.props.ready && this.props.classId === this.emptyClassId
        ? workspace?.querySelector<HTMLElement>('[data-builder-empty-action]')
        : null;
    focusBuilderTarget(emptyEntry ?? workspace?.querySelector<HTMLElement>('[data-builder-entry]'));
  }

  componentDidMount() {
    const request = this.props.requested.current;
    if (request?.classId !== this.props.classId) return;
    this.props.requested.current = null;
    if (request.preferAddMusic) this.emptyClassId = request.classId;
    if (document.activeElement === document.body) this.focusEntry();
    if (this.props.ready) this.emptyClassId = null;
  }

  getSnapshotBeforeUpdate() {
    const active = document.activeElement;
    return active?.hasAttribute('data-builder-entry') &&
      this.props.workspace.current?.contains(active)
      ? active
      : null;
  }

  componentDidUpdate(previous: Props, _state: unknown, focused: Element | null) {
    if (previous.classId !== this.props.classId) this.emptyClassId = null;
    if (focused && !focused.isConnected && document.activeElement === document.body)
      this.focusEntry();
    if (this.props.ready) this.emptyClassId = null;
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
