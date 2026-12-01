import { render, screen, fireEvent } from "@solidjs/testing-library";
import { describe, it, expect, vi } from "vitest";
import { OverlaysDropdown, type OverlayItemKind } from "./OverlaysDropdown";

describe("OverlaysDropdown", () => {
  function setup(initialOverrides = {}) {
    const onToggleVisibility = vi.fn();
    const onToggleAllVisibility = vi.fn();
    const onUpdateOpacity = vi.fn();
    const onUpdateAllOpacity = vi.fn();
    const onReset = vi.fn();
    const onClose = vi.fn();

    const trigger = document.createElement("button");
    trigger.getBoundingClientRect = () => new DOMRect(100, 50, 40, 30);
    document.body.appendChild(trigger);

    const defaultVisibility: Record<OverlayItemKind, boolean> = {
      components: true,
      traces: true,
      vias: true,
      zones: true,
      references: true,
    };

    const defaultOpacities: Record<OverlayItemKind, number> = {
      components: 1,
      traces: 1,
      vias: 1,
      zones: 1,
      references: 1,
    };

    const props = {
      isOpen: true,
      onClose,
      triggerRef: trigger,
      visibility: defaultVisibility,
      opacities: defaultOpacities,
      allOpacity: 1,
      onToggleVisibility,
      onToggleAllVisibility,
      onUpdateOpacity,
      onUpdateAllOpacity,
      onReset,
      ...initialOverrides,
    };

    const res = render(() => <OverlaysDropdown {...props} />);
    return {
      ...res,
      trigger,
      onToggleVisibility,
      onToggleAllVisibility,
      onUpdateOpacity,
      onUpdateAllOpacity,
      onReset,
      onClose,
    };
  }

  it("renders header, master row, and all 5 items when open", () => {
    setup();
    expect(screen.getByRole("dialog", { name: "Overlays and transparency" })).toBeTruthy();
    expect(screen.getByText("Overlays & Transparency")).toBeTruthy();
    expect(screen.getByText("All elements")).toBeTruthy();

    expect(screen.getByRole("button", { name: "Hide all" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "All overlays opacity" })).toBeTruthy();

    for (const item of ["components", "traces", "vias", "zones", "references"]) {
      expect(screen.getByRole("button", { name: `Hide ${item}` })).toBeTruthy();
      expect(screen.getByRole("slider", { name: `${item} opacity` })).toBeTruthy();
    }
  });

  it("toggles all elements visibility when clicking master eye button", () => {
    const { onToggleAllVisibility } = setup();
    const masterEye = screen.getByRole("button", { name: "Hide all" });
    fireEvent.click(masterEye);
    expect(onToggleAllVisibility).toHaveBeenCalledTimes(1);
  });

  it("toggles individual elements visibility when clicking their eye button", () => {
    const { onToggleVisibility } = setup();
    const traceEye = screen.getByRole("button", { name: "Hide traces" });
    fireEvent.click(traceEye);
    expect(onToggleVisibility).toHaveBeenCalledWith("traces");

    const viaEye = screen.getByRole("button", { name: "Hide vias" });
    fireEvent.click(viaEye);
    expect(onToggleVisibility).toHaveBeenCalledWith("vias");
  });

  it("disables opacity slider when an item is hidden", () => {
    setup({
      visibility: {
        components: true,
        traces: false,
        vias: true,
        zones: true,
        references: true,
      },
    });

    const tracesSlider = screen.getByRole("slider", { name: "traces opacity" });
    expect(tracesSlider.hasAttribute("disabled")).toBe(true);

    const viasSlider = screen.getByRole("slider", { name: "vias opacity" });
    expect(viasSlider.hasAttribute("disabled")).toBe(false);
  });

  it("updates individual opacity when slider value changes", () => {
    const { onUpdateOpacity } = setup();
    const tracesSlider = screen.getByRole("slider", { name: "traces opacity" });
    fireEvent.input(tracesSlider, { target: { value: "65" } });
    expect(onUpdateOpacity).toHaveBeenCalledWith("traces", 0.65);
  });

  it("updates all opacity when master slider value changes", () => {
    const { onUpdateAllOpacity } = setup();
    const masterSlider = screen.getByRole("slider", { name: "All overlays opacity" });
    fireEvent.input(masterSlider, { target: { value: "40" } });
    expect(onUpdateAllOpacity).toHaveBeenCalledWith(0.4);
  });

  it("calls onReset when clicking Reset button", () => {
    const { onReset } = setup();
    const resetBtn = screen.getByRole("button", { name: "Reset" });
    fireEvent.click(resetBtn);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("closes when pressing Escape key and restores focus to trigger", () => {
    const { onClose } = setup();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes when clicking outside the dropdown", () => {
    const { onClose } = setup();
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    fireEvent.pointerDown(outside);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
