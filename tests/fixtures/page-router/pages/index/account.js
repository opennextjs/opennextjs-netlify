const Account = ({ title }) => (
  <div>
    <h1 data-testid="title">{title}</h1>
  </div>
)

export const getStaticProps = () => ({ props: { title: 'Prerendered page under /index' } })

export default Account
