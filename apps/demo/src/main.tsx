import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

interface Product {
  id: number
  name: string
  price: number
}

function Shop() {
  const [products, setProducts] = useState<Product[] | null>(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')

  const load = () => {
    setError('')
    fetch('/api/products')
      .then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json()
      })
      .then(data => setProducts(data.products))
      .catch((err: Error) => {
        setProducts([])
        setError(`Could not load products: ${err.message}`)
        console.error('product load failed', err)
      })
  }

  useEffect(load, [])

  // XHR on purpose — axios and older code still ride it, so the agent must too.
  const checkout = () => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/checkout')
    xhr.setRequestHeader('content-type', 'application/json')
    xhr.setRequestHeader('authorization', 'Bearer super-secret-token')
    xhr.onload = () => {
      setStatus(xhr.status === 200 ? 'Order placed' : `Checkout failed (${xhr.status})`)
      console.log('checkout response', xhr.responseText)
    }
    xhr.onerror = () => setStatus('Checkout failed — network error')
    xhr.send(JSON.stringify({ card: '4111111111111111', cvv: '123', password: 'hunter2', items: [1, 2] }))
  }

  return (
    <main
      style={{
        font: '15px/1.6 system-ui',
        padding: 40,
        maxWidth: 640,
        margin: '0 auto',
        background: '#f4ecda',
        color: '#2b241d',
        minHeight: '100vh',
      }}
    >
      <h1 style={{ fontSize: 22 }}>Demo Shop</h1>
      <p style={{ color: '#665844', fontSize: 13 }}>build demo-1.4.0</p>

      {products === null ? <p>Loading…</p> : null}
      {products?.length ? (
        <ul>
          {products.map(product => (
            <li key={product.id} style={{ padding: '4px 0' }}>
              {product.name} — ${(product.price / 100).toFixed(2)}
            </li>
          ))}
        </ul>
      ) : null}
      {products?.length === 0 && !error ? <p style={{ color: '#665844' }}>No products available.</p> : null}
      {error ? <p style={{ color: '#ab3733' }}>{error}</p> : null}

      <div style={{ display: 'flex', gap: 8, marginTop: 20 }}>
        <button type="button" onClick={load} data-testid="reload" style={btn}>
          Reload
        </button>
        <button type="button" onClick={checkout} data-testid="checkout" style={btn}>
          Checkout
        </button>
      </div>
      {status ? (
        <p data-testid="status" style={{ marginTop: 12 }}>
          {status}
        </p>
      ) : null}
    </main>
  )
}

const btn: React.CSSProperties = {
  font: 'inherit',
  padding: '8px 14px',
  borderRadius: 8,
  border: '1px solid #e7dbc0',
  background: '#fffdf7',
  color: 'inherit',
  cursor: 'pointer',
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Shop />
  </StrictMode>,
)
