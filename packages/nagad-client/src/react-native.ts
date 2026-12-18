import { createNagadCheckout, type CheckoutOptions } from "./index.js";

export interface ReactNativeCheckoutOptions extends CheckoutOptions {
  /** Merchant callback URL pattern to intercept */
  callbackUrl: string;
  /** Optional allowed hosts for in-webview navigation (e.g. ['mynagad.com', 'nagad.com.bd']) */
  allowedHosts?: string[];
}

/**
 * Navigation state change and request interception handler for React Native WebView (react-native-webview).
 * Intercepts callback URL redirections and deep links safely.
 */
export function createWebViewNavigationHandler(
  options: ReactNativeCheckoutOptions,
) {
  const machine = createNagadCheckout(options);
  const expectedCallback = new URL(options.callbackUrl);
  let lastCallback: string | undefined;

  const handleIntercept = (currentUrl: string): boolean => {
    let current: URL;
    try {
      current = new URL(currentUrl);
    } catch {
      return false;
    }

    let matchesRequiredQuery = true;
    expectedCallback.searchParams.forEach((value, key) => {
      if (!current.searchParams.getAll(key).includes(value)) matchesRequiredQuery = false;
    });
    if (matchesRequiredQuery && current.protocol === expectedCallback.protocol &&
        current.host === expectedCallback.host &&
        current.pathname === expectedCallback.pathname &&
        !current.username && !current.password) {
      if (lastCallback !== current.search) {
        lastCallback = current.search;
        machine.handleCallback(current.searchParams);
      }
      return false;
    }

    if (options.allowedHosts?.length) {
      const host = current.hostname.toLowerCase();
      return options.allowedHosts.some((allowed) => {
        const domain = allowed.toLowerCase();
        return host === domain || host.endsWith("." + domain);
      });
    }

    return true;
  };

  return {
    machine,
    /**
     * Prop for WebView onShouldStartLoadWithRequest.
     * Prevents the WebView from loading the merchant callback URL directly.
     */
    onShouldStartLoadWithRequest: (request: { url: string }) => {
      return handleIntercept(request.url);
    },

    /**
     * Prop for WebView onNavigationStateChange.
     * Fallback for platforms where onShouldStartLoadWithRequest is bypassed.
     */
    onNavigationStateChange: (navState: {
      url: string;
      canGoBack?: boolean;
    }) => {
      return handleIntercept(navState.url);
    },

    handleHardwareBackPress: (
      canGoBack: boolean,
      webViewRef?: { goBack: () => void },
    ): boolean => {
      if (canGoBack && webViewRef) {
        webViewRef.goBack();
        return true;
      }
      options.onClose?.();
      return false;
    },
  };
}
