import { isPublicDemo } from "@/lib/public-demo"
import OpenerWorkspace from "@/components/opener-workspace"

export default function Home() {
  return <OpenerWorkspace publicDemo={isPublicDemo()} />
}
