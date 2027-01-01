import { Component, type ErrorInfo, type ReactNode } from 'react';
import { getReadableErrorMessage } from '../firebase/errors';
import { BrandLogo } from './BrandLogo';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Catches unexpected runtime or wrapped Firestore errors and offers a clean recovery action.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: getReadableErrorMessage(error),
    };
  }

  public componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Jamify ErrorBoundary caught error:', error, info.componentStack);
  }

  private handleReload = () => {
    this.setState({ hasError: false, errorMessage: '' });
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0A0B0D] text-[#F5F6F3] jamify-atmosphere-room jamify-draft-grid flex flex-col items-center justify-center p-6">
          <div className="w-full max-w-md bg-[#101216] border border-[#343C47] rounded-[2px] overflow-hidden jamify-dialog">
            <div className="px-6 py-4 border-b border-[#232830]">
              <BrandLogo size="sm" />
            </div>
            <div className="px-6 py-7 space-y-2.5">
              <h1 className="font-display text-2xl font-bold text-[#F5F6F3] tracking-[-0.03em]">
                Something went wrong
              </h1>
              <p className="text-sm text-[#A1A9B3] leading-relaxed">
                {this.state.errorMessage || 'An unexpected error interrupted your session.'}
              </p>
            </div>
            <div className="px-6 py-4 border-t border-[#232830] bg-[#060708]">
              <button
                type="button"
                onClick={this.handleReload}
                className="jamify-press w-full min-h-[46px] py-2.5 px-5 rounded-[2px] bg-[#C9F23D] hover:bg-[#D7F766] text-[#060708] text-sm font-semibold whitespace-nowrap"
              >
                Reload Jamify
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
