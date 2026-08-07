import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ConfirmDialog } from "./ConfirmDialog";

const baseProps = {
  title: "Delete chat",
  message: 'Delete "My chat"? This cannot be undone.',
  confirmLabel: "Delete",
  cancelLabel: "Cancel",
};

describe("ConfirmDialog", () => {
  it("renders the title and message", () => {
    render(<ConfirmDialog {...baseProps} onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.getByText("Delete chat")).toBeInTheDocument();
    expect(screen.getByText('Delete "My chat"? This cannot be undone.')).toBeInTheDocument();
  });

  it("calls onConfirm when the confirm button is clicked", () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog {...baseProps} onConfirm={onConfirm} onCancel={() => {}} />);
    fireEvent.click(screen.getByText("Delete"));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("calls onCancel when the cancel button is clicked", () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog {...baseProps} onConfirm={() => {}} onCancel={onCancel} />);
    fireEvent.click(screen.getByText("Cancel"));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("calls onCancel when the backdrop is clicked", () => {
    const onCancel = vi.fn();
    const { container } = render(
      <ConfirmDialog {...baseProps} onConfirm={() => {}} onCancel={onCancel} />,
    );
    const overlay = container.querySelector(".confirm-overlay");
    expect(overlay).not.toBeNull();
    fireEvent.click(overlay as Element);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("does not call onCancel when the dialog card itself is clicked", () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog {...baseProps} onConfirm={() => {}} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole("alertdialog"));
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("calls onCancel when Escape is pressed", () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog {...baseProps} onConfirm={() => {}} onCancel={onCancel} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
