import HomepageStudio, { getServerSideProps } from "./index";

export { getServerSideProps };

export default function StudioEditPage(props) {
  return <HomepageStudio {...props} studioMode="edit" />;
}
