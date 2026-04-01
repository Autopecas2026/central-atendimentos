import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from 'react-error-boundary'
import './index.css'
import App from './App.jsx'

function ErrorFallback({error}) {
  return (
    <div role="alert" style={{color: 'red', padding: '20px', fontFamily: 'monospace'}}>
      <p>Something went wrong:</p>
      <pre style={{background: '#ffebee', padding: '10px'}}>{error.message}</pre>
    </div>
  )
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary FallbackComponent={ErrorFallback}>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
