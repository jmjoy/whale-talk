import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Select } from "./Select";

const options = [
  { value: "auto", label: "Auto" },
  { value: "zh-CN", label: "中文" },
  { value: "en", label: "English" },
] as const;

describe("Select", () => {
  it("renders the selected label on the trigger", () => {
    render(<Select value="auto" options={options} onChange={() => {}} />);
    expect(screen.getByRole("button")).toHaveTextContent("Auto");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("opens the menu on click and selects an option", () => {
    const onChange = vi.fn();
    render(<Select value="auto" options={options} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: "中文" }));
    expect(onChange).toHaveBeenCalledWith("zh-CN");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("navigates with arrow keys and selects with Enter", () => {
    const onChange = vi.fn();
    render(<Select value="auto" options={options} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button"));
    const listbox = screen.getByRole("listbox");
    fireEvent.keyDown(listbox, { key: "ArrowDown" });
    fireEvent.keyDown(listbox, { key: "ArrowDown" });
    fireEvent.keyDown(listbox, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("en");
  });

  it("closes on Escape and restores focus to the trigger", () => {
    render(<Select value="auto" options={options} onChange={() => {}} />);
    const trigger = screen.getByRole("button");
    fireEvent.click(trigger);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("closes when clicking outside", () => {
    render(
      <div>
        <Select value="auto" options={options} onChange={() => {}} />
        <button type="button">outside</button>
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Auto" }));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("button", { name: "outside" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
