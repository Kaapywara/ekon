# Ekon como SaaS

O protótipo já vale como peça de portfólio porque mostra um fluxo de negócio de ponta a ponta. Para descobrir se há um produto, o primeiro alvo pode ser uma pequena loja que hoje registra vendas em papel ou planilha e precisa de catálogo, caixa e relatório diário.

| Etapa | Entrega | Como saber se funcionou |
| --- | --- | --- |
| Piloto com uma loja | Cadastro rápido, busca por código, venda, fechamento diário e exportação CSV | O responsável opera um turno com dados de teste e consegue conferir o fechamento com os pedidos lançados. |
| Acesso e isolamento | Login, papéis de dono e caixa, vínculo entre usuário e loja, consultas filtradas pela loja autorizada e testes entre duas lojas | Cada usuário só acessa dados e operações da loja permitida. |
| Operação hospedada | PostgreSQL com migrações, HTTPS, backups automatizados, teste de restauração e acompanhamento de falhas | As vendas de teste sobrevivem a reinício e a loja recupera uma cópia de dados em um ambiente separado. |
| Validação comercial | Piloto acompanhado e conversa sobre preço, com atenção a pedidos de integração fiscal, estoque e pagamentos | O comerciante confirma que pretende continuar usando e há evidência de disposição a pagar. |

O schema já tem `business_id`, mas as rotas usam a empresa de ID 1. O primeiro trabalho para atender várias lojas é obter a empresa da sessão autenticada e verificar esse limite em toda operação de catálogo e venda.
