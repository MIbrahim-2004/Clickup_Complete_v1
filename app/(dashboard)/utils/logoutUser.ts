import { createClient } from "@/lib/supabase/client";
import { clearCurrentUserCache } from "@/lib/supabase/auth";
import queryClient from "@/app/lib/react-query";

export const logoutUser = async () => {
  clearCurrentUserCache();
  queryClient.clear();
  const supabase = createClient();
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
};
