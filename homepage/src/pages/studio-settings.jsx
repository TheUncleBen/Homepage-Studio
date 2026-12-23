import HomepageStudio, { getServerSideProps } from "./index";

export { getServerSideProps };

export default function StudioSettingsPage(props) {
  return <HomepageStudio {...props} studioMode="settings" />;
}
