# LinkFlag

Encurtador de links baseado em subdomínios dedicados de segundo nível (`https://nomedolink.go.seudominio.com`), com painel de métricas em `https://app.seudominio.com`, proteção anti-bot em duas camadas, geolocalização com bandeiras Iconify e analytics assíncrono em MongoDB.

## Preservação do Domínio Raiz

O domínio raiz (`https://seudominio.com`) **não é alterado** e continua a apontar para o projeto já hospedado.
O LinkFlag opera exclusivamente sob:

- **Links encurtados:** `https://nomedolink.go.seudominio.com` (ex.: `https://minhaloja.go.seudominio.com`)
- **Painel / Dashboard:** `https://app.seudominio.com`

---

## Instalação Local

1. Instale as dependências:
   ```bash
   npm install
