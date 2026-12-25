/*
 * This software is licensed under a dual-license model:
 * 1. Under the Affero General Public License (AGPL) for open-source use.
 * 2. With additional terms tailored to individual users (e.g., traders and investors):
 *
 *    - Individual users may use this software for personal profit (e.g., trading/investing)
 *      without releasing proprietary strategies.
 *
 *    - Redistribution, public tools, or commercial use require compliance with AGPL
 *      or a commercial license. Contact: license@tradiny.com
 *
 * For full details, see the LICENSE.md file in the root directory of this project.
 */

/** Debounce helper: collapses a burst of calls into one trailing invocation. */
function debounce<A extends unknown[]>(
  func: (...args: A) => void,
  wait: number,
): (...args: A) => void {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  return function (...args: A): void {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    timeout = setTimeout(() => func(...args), wait);
  };
}

/** Milliseconds to wait before dropping the popup from the DOM after hiding. */
const HIDE_ANIMATION_MS = 50;

type CloseCallback = () => void;

/**
 * A modal-ish popup anchored to a target element: backdrop, optional close
 * button, and keyboard handling (Escape closes, Enter confirms when the user
 * is not typing in a field).
 */
export class PopupWindow {
  private targetElement: HTMLElement;
  private popupElement: HTMLElement;
  private backdrop: HTMLElement;
  private contentContainer: HTMLElement;
  private closeEvents: CloseCallback[] = [];
  private boundHandleKeyDown: (event: KeyboardEvent) => void;
  private debouncedAdjustPopup: () => void;
  private resizeObserver: ResizeObserver;
  private closeDisabled: boolean;
  private closed = false;

  /**
   * `width` is accepted for call-site compatibility but deliberately ignored:
   * the popup sizes itself to its content (max-width 100%).
   */
  constructor(targetElementId: string, _width?: string | number, closeDisabled = false) {
    const target = document.getElementById(targetElementId);
    if (!target) {
      throw new Error(`PopupWindow: no element with id "${targetElementId}"`);
    }
    this.targetElement = target;
    this.closeDisabled = closeDisabled;

    this.backdrop = document.createElement("div");
    this.popupElement = document.createElement("div");
    this.contentContainer = document.createElement("div");

    this.debouncedAdjustPopup = debounce((): void => this.adjustPopup(), 100);
    this.boundHandleKeyDown = this.handleKeyDown.bind(this);

    this.buildPopup();

    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === this.popupElement) {
          this.debouncedAdjustPopup();
        }
      }
    });
    this.resizeObserver.observe(this.popupElement);
  }

  private buildPopup(): void {
    const backdrop = this.backdrop;
    backdrop.style.position = "absolute";
    backdrop.style.top = "0";
    backdrop.style.left = "0";
    backdrop.style.width = "100%";
    backdrop.style.height = "100%";
    backdrop.style.zIndex = "1";
    backdrop.classList.add("backdrop-show");
    if (!this.closeDisabled) {
      backdrop.addEventListener("click", () => this.closePopup());
    }

    const popup = this.popupElement;
    popup.style.position = "absolute";
    popup.style.left = "50%";
    popup.style.top = "5%";
    popup.style.transform = "translate(-50%, 0%)";
    popup.style.maxWidth = "100%";
    popup.style.zIndex = "2";
    popup.style.overflowY = "auto";
    popup.style.maxHeight = "80%";
    popup.classList.add("popup-show");

    popup.appendChild(this.contentContainer);

    if (!this.closeDisabled) {
      const closeButton = document.createElement("button");
      closeButton.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" fill="currentColor" class="bi bi-x-lg" viewBox="0 0 16 16">
            <path d="M2.146 2.854a.5.5 0 1 1 .708-.708L8 7.293l5.146-5.147a.5.5 0 0 1 .708.708L8.707 8l5.147 5.146a.5.5 0 0 1-.708.708L8 8.707l-5.146 5.147a.5.5 0 0 1-.708-.708L7.293 8z"/>
            </svg>`;
      closeButton.style.position = "absolute";
      closeButton.style.top = "5px";
      closeButton.style.right = "5px";
      closeButton.style.height = "16px";
      closeButton.style.width = "16px";
      closeButton.style.padding = "0";
      closeButton.style.border = "none";
      closeButton.style.background = "none";
      closeButton.style.cursor = "pointer";
      closeButton.style.color = "inherit";
      closeButton.addEventListener("click", (e: MouseEvent) => {
        e.stopPropagation();
        this.closePopup();
      });
      popup.appendChild(closeButton);
    }

    this.targetElement.appendChild(this.backdrop);
    this.targetElement.appendChild(this.popupElement);

    if (!this.closeDisabled) {
      document.addEventListener("keydown", this.boundHandleKeyDown);
    }
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      this.closePopup();
    } else if (event.key === "Enter") {
      this.clickLastButtonIfNotEditing();
    }
  }

  clickFirstButton(): void {
    const button = this.popupElement.querySelector<HTMLInputElement>(
      'input[type="button"]',
    );
    button?.click();
  }

  clickLastButtonIfNotEditing(): void {
    const activeElement = document.activeElement;

    if (
      activeElement?.tagName !== "TEXTAREA" &&
      activeElement?.tagName !== "INPUT"
    ) {
      const buttons = this.popupElement.querySelectorAll<HTMLInputElement>(
        'input[type="button"]',
      );
      if (buttons.length > 0) {
        buttons[buttons.length - 1].click();
      }
    }
  }

  render(content: string): void {
    this.contentContainer.innerHTML = content;
    this.adjustPopup();
  }

  adjustPopup(): void {
    const maxHeight = this.targetElement.clientHeight;
    if (this.popupElement.scrollHeight > maxHeight - 200) {
      this.popupElement.style.overflowY = "scroll";
    } else {
      this.popupElement.style.overflowY = "hidden";
    }
  }

  closePopup(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;

    document.removeEventListener("keydown", this.boundHandleKeyDown);
    this.resizeObserver.disconnect();

    this.popupElement.classList.remove("popup-show");
    this.popupElement.classList.add("popup-hide");
    this.backdrop.classList.remove("backdrop-show");
    this.backdrop.classList.add("backdrop-hide");

    setTimeout(() => {
      this.popupElement.remove();
      this.backdrop.remove();
    }, HIDE_ANIMATION_MS);

    for (const callback of this.closeEvents) {
      callback();
    }
  }

  onClose(callback: CloseCallback): void {
    this.closeEvents.push(callback);
  }
}
